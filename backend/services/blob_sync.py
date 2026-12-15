"""Vercel Blob persistence mirror for serverless deployments.

Vercel Functions only have ephemeral /tmp storage. When ``BLOB_READ_WRITE_TOKEN`` is
present (Vercel Blob connected to the ``cuedose-api`` project), runtime SQLite and
media are mirrored to Blob:

    cuedose/state/cuedose.db          <- SQLite database
    cuedose/static/{relative path}    <- uploaded strips + synthesized MP3 clips

Local/Docker deployments never set this token, so they keep using SQLite + static
files on disk unchanged.
"""
from __future__ import annotations

import asyncio
import logging
import mimetypes
import os
from pathlib import Path
from typing import Any

import httpx

import db
from config import Settings

logger = logging.getLogger("cuedose.blob")

BLOB_ROOT = "cuedose"
STATE_PREFIX = f"{BLOB_ROOT}/state/"
DB_BLOB_PATH = f"{STATE_PREFIX}cuedose.db"
STATIC_PREFIX = f"{BLOB_ROOT}/static/"


class BlobMirror:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.sync_lock = asyncio.Lock()
        self.write_lock = asyncio.Lock()
        self._hydrated = False
        self._static_hydrated = False
        self._db_etag: str | None = None
        # relative path -> (size, mtime_ns) for files already uploaded / known in remote
        self._known_static: dict[str, tuple[int, int]] = {}

    # ------------------------------------------------------------- SDK hooks
    async def _put_blob(self, pathname: str, data: bytes, content_type: str) -> str:
        from vercel.blob import put_blob

        result = await put_blob(
            pathname,
            data,
            access="public",
            allow_overwrite=True,
            add_random_suffix=False,
            content_type=content_type,
        )
        return str(getattr(result, "etag", "") or "")

    async def _list_blobs(self, prefix: str) -> list[dict[str, Any]]:
        from vercel.blob import query_blobs

        items: list[dict[str, Any]] = []
        async for blob in query_blobs(prefix=prefix):
            items.append(
                {
                    "pathname": str(getattr(blob, "pathname", "")),
                    "url": str(getattr(blob, "url", "")),
                    "size": int(getattr(blob, "size", 0) or 0),
                    "etag": str(getattr(blob, "etag", "") or ""),
                }
            )
        return items

    async def _head_blob(self, pathname: str) -> dict[str, Any] | None:
        """Direct existence check (guards against a transient list miss on cold starts)."""
        try:
            from vercel.blob import head_blob

            blob = await head_blob(pathname)
            return {
                "pathname": str(getattr(blob, "pathname", pathname)),
                "url": str(getattr(blob, "url", "")),
                "size": int(getattr(blob, "size", 0) or 0),
                "etag": str(getattr(blob, "etag", "") or ""),
            }
        except Exception:
            return None

    async def _delete_blobs(self, pathnames: list[str]) -> None:
        if not pathnames:
            return
        from vercel.blob import delete_blob

        for index in range(0, len(pathnames), 500):
            await delete_blob(pathnames[index : index + 500])

    async def _download(self, url: str) -> bytes:
        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
            response = await client.get(url)
            response.raise_for_status()
            return response.content

    # ------------------------------------------------------------- local helpers
    def _local_files(self) -> dict[str, Path]:
        base = self.settings.static_dir
        if not base.exists():
            return {}
        files: dict[str, Path] = {}
        for path in base.rglob("*"):
            if not path.is_file():
                continue
            rel = path.relative_to(base).as_posix()
            if any(part.startswith(".") for part in rel.split("/")):
                continue  # in-flight temp files/dirs
            files[rel] = path
        return files

    @staticmethod
    def _signature(path: Path) -> tuple[int, int]:
        stat = path.stat()
        return (stat.st_size, stat.st_mtime_ns)

    def _clear_local_state(self) -> None:
        db_path = Path(self.settings.db_path)
        db_path.unlink(missing_ok=True)
        for sub in ("strips", "audio"):
            folder = self.settings.static_dir / sub
            if folder.exists():
                for child in folder.rglob("*"):
                    if child.is_file():
                        child.unlink(missing_ok=True)
        db.init_db(db_path)
        self._known_static = {}
        self._static_hydrated = False

    async def _sync_static_from_remote(self, remote_blobs: list[dict[str, Any]]) -> None:
        base = self.settings.static_dir.resolve()
        base.mkdir(parents=True, exist_ok=True)
        remote: dict[str, dict[str, Any]] = {}
        for blob in remote_blobs:
            pathname = blob.get("pathname", "")
            if not pathname.startswith(STATIC_PREFIX):
                continue
            rel = pathname[len(STATIC_PREFIX) :]
            if not rel or ".." in rel.split("/"):
                continue
            remote[rel] = blob

        local = self._local_files()
        for rel, blob in remote.items():
            dest = (base / rel).resolve()
            if base not in dest.parents:
                continue
            if dest.is_file() and dest.stat().st_size == blob.get("size"):
                continue
            data = await self._download(blob["url"])
            dest.parent.mkdir(parents=True, exist_ok=True)
            temp = dest.with_name(dest.name + ".dl")
            temp.write_bytes(data)
            os.replace(temp, dest)

        for rel, path in local.items():
            if rel not in remote:
                path.unlink(missing_ok=True)

        self._known_static = {rel: self._signature(p) for rel, p in self._local_files().items()}

    # --------------------------------------------------------------- public API
    async def refresh_from_remote(self, include_static: bool = True) -> None:
        """Pull the latest DB (and optionally media) if the remote state changed.

        API mutations only need the small DB snapshot; downloading every strip/audio blob
        on each bind made image binding unnecessarily slow. Static media is hydrated lazily
        for /static requests and strip verification.
        """
        async with self.sync_lock:
            state_blobs = await self._list_blobs(STATE_PREFIX)
            db_blob = next((b for b in state_blobs if b["pathname"] == DB_BLOB_PATH), None)
            if db_blob is None:
                # A cold instance must never assume an empty store if the list call missed it.
                db_blob = await self._head_blob(DB_BLOB_PATH)
            if db_blob is None:
                if not self._hydrated:
                    # Cold start with an empty store: keep the freshly initialised empty schema.
                    self._hydrated = True
                    self._db_etag = None
                    self._static_hydrated = False
                    return
                if self._db_etag is not None:
                    # The remote state disappeared (e.g. store cleared): reset the mirror.
                    self._clear_local_state()
                    self._db_etag = None
                    self._static_hydrated = False
                return

            remote_etag = str(db_blob.get("etag") or "")
            db_changed = not (self._hydrated and remote_etag and remote_etag == self._db_etag)
            if db_changed:
                db_data = await self._download(db_blob["url"])
                db_path = Path(self.settings.db_path)
                db_path.parent.mkdir(parents=True, exist_ok=True)
                temp_db = db_path.with_name(db_path.name + ".dl")
                temp_db.write_bytes(db_data)
                os.replace(temp_db, db_path)
                self._db_etag = remote_etag or None
                self._hydrated = True
                self._static_hydrated = False

            if include_static and not self._static_hydrated:
                remote_static = await self._list_blobs(STATIC_PREFIX)
                await self._sync_static_from_remote(remote_static)
                self._static_hydrated = True

    async def persist_to_remote(self) -> None:
        """Mirror changed static media and the SQLite DB to Blob (DB uploaded last)."""
        async with self.sync_lock:
            local = self._local_files()

            if self._static_hydrated:
                remote_blobs = await self._list_blobs(STATIC_PREFIX)
                remote_paths = {
                    b["pathname"]: b["pathname"][len(STATIC_PREFIX) :]
                    for b in remote_blobs
                    if b["pathname"].startswith(STATIC_PREFIX)
                }
                # Only a fully hydrated instance knows which remote media is stale.
                stale = [pathname for pathname, rel in remote_paths.items() if rel not in local]
                if stale:
                    await self._delete_blobs(stale)
            else:
                remote_paths = {}

            for rel, path in local.items():
                signature = self._signature(path)
                in_remote = (
                    self._static_hydrated and f"{STATIC_PREFIX}{rel}" in remote_paths
                )
                if in_remote and self._known_static.get(rel) == signature:
                    continue
                if not self._static_hydrated and self._known_static.get(rel) == signature:
                    continue
                content_type = mimetypes.guess_type(rel)[0] or "application/octet-stream"
                await self._put_blob(f"{STATIC_PREFIX}{rel}", path.read_bytes(), content_type)
                self._known_static[rel] = signature

            # Drop remembered signatures for files that no longer exist.
            self._known_static = {
                rel: sig for rel, sig in self._known_static.items() if rel in local
            }

            db_path = Path(self.settings.db_path)
            if db_path.is_file():
                etag = await self._put_blob(
                    DB_BLOB_PATH, db_path.read_bytes(), "application/x-sqlite3"
                )
                self._db_etag = etag or None
                self._hydrated = True
