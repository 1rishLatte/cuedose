from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

import db
from config import BASE_DIR, Settings
from services.blob_sync import (
    DB_BLOB_PATH,
    STATIC_PREFIX,
    BlobMirror,
)


class FakeRemote:
    """In-memory stand-in for Vercel Blob using the BlobMirror hook methods."""

    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.counter = 0
        self.hide_db_from_list = False

    async def head_blob(self, pathname: str) -> dict | None:
        item = self.objects.get(pathname)
        if not item:
            return None
        data, etag = item
        return {"pathname": pathname, "url": f"mem://{pathname}", "size": len(data), "etag": etag}

    async def put_blob(self, pathname: str, data: bytes, content_type: str) -> str:
        self.counter += 1
        etag = f'"etag-{self.counter}"'
        self.objects[pathname] = (data, etag)
        return etag

    async def list_blobs(self, prefix: str) -> list[dict]:
        return [
            {
                "pathname": path,
                "url": f"mem://{path}",
                "size": len(data),
                "etag": etag,
            }
            for path, (data, etag) in self.objects.items()
            if path.startswith(prefix)
            and not (self.hide_db_from_list and path == DB_BLOB_PATH)
        ]

    async def delete_blobs(self, pathnames: list[str]) -> None:
        for path in pathnames:
            self.objects.pop(path, None)

    async def download(self, url: str) -> bytes:
        assert url.startswith("mem://")
        path = url[len("mem://") :]
        return self.objects[path][0]


def _mirror(tmp_path: Path, remote: FakeRemote) -> BlobMirror:
    settings = Settings(
        static_dir=tmp_path / "static",
        seed_assets_dir=BASE_DIR / "seed_assets",
        db_path=tmp_path / "cuedose.db",
        blob_sync_enabled=True,
    )
    settings.ensure_dirs()
    db.init_db(settings.db_path)
    mirror = BlobMirror(settings)
    mirror._put_blob = remote.put_blob  # type: ignore[method-assign]
    mirror._list_blobs = remote.list_blobs  # type: ignore[method-assign]
    mirror._head_blob = remote.head_blob  # type: ignore[method-assign]
    mirror._delete_blobs = remote.delete_blobs  # type: ignore[method-assign]
    mirror._download = remote.download  # type: ignore[method-assign]
    return mirror


def _seed_local_state(mirror: BlobMirror) -> None:
    settings = mirror.settings
    (settings.static_dir / "strips").mkdir(parents=True, exist_ok=True)
    (settings.static_dir / "audio" / "abc").mkdir(parents=True, exist_ok=True)
    (settings.static_dir / "strips" / "med-1.jpg").write_bytes(b"strip-photo-bytes")
    (settings.static_dir / "audio" / "abc" / "morning.mp3").write_bytes(b"ID3-audio-bytes")
    with db.connection(settings.db_path) as conn:
        conn.execute(
            """
            INSERT INTO prescriptions (id, status, language, created_at)
            VALUES ('rx_1', 'published', 'en', '2026-01-01T00:00:00+00:00')
            """
        )


def test_persist_then_cold_instance_hydrates_db_and_static(tmp_path: Path) -> None:
    remote = FakeRemote()
    warm = _mirror(tmp_path / "instance-a", remote)
    _seed_local_state(warm)

    asyncio.run(warm.persist_to_remote())
    assert DB_BLOB_PATH in remote.objects
    assert f"{STATIC_PREFIX}strips/med-1.jpg" in remote.objects
    assert f"{STATIC_PREFIX}audio/abc/morning.mp3" in remote.objects

    # Fresh serverless instance (empty /tmp) hydrates when the first request arrives.
    cold = _mirror(tmp_path / "instance-b", remote)
    asyncio.run(cold.refresh_from_remote())
    settings = cold.settings
    assert (settings.static_dir / "strips" / "med-1.jpg").read_bytes() == b"strip-photo-bytes"
    assert (settings.static_dir / "audio" / "abc" / "morning.mp3").read_bytes() == b"ID3-audio-bytes"
    assert db.get_published(settings.db_path)["id"] == "rx_1"


def test_persist_replaces_changed_static_files_and_deletes_stale_blobs(tmp_path: Path) -> None:
    remote = FakeRemote()
    warm = _mirror(tmp_path / "instance-a", remote)
    _seed_local_state(warm)
    asyncio.run(warm.persist_to_remote())
    # Full hydration is what lets a mutation delete stale remote media (seed/reset path).
    asyncio.run(warm.refresh_from_remote(include_static=True))
    first_audio_etag = remote.objects[f"{STATIC_PREFIX}audio/abc/morning.mp3"][1]

    settings = warm.settings
    # Simulate a re-bind replacing a strip, a new audio clip, and old audio removed.
    (settings.static_dir / "strips" / "med-1.jpg").write_bytes(b"replaced-strip-photo")
    (settings.static_dir / "audio" / "abc" / "morning.mp3").unlink()
    (settings.static_dir / "audio" / "abc" / "night.mp3").write_bytes(b"ID3-night-audio")
    with db.connection(settings.db_path) as conn:
        conn.execute("UPDATE prescriptions SET language = 'hi' WHERE id = 'rx_1'")
    asyncio.run(warm.persist_to_remote())

    assert remote.objects[f"{STATIC_PREFIX}strips/med-1.jpg"][0] == b"replaced-strip-photo"
    assert f"{STATIC_PREFIX}audio/abc/morning.mp3" not in remote.objects
    assert remote.objects[f"{STATIC_PREFIX}audio/abc/night.mp3"][0] == b"ID3-night-audio"
    assert remote.objects[f"{STATIC_PREFIX}audio/abc/night.mp3"][1] != first_audio_etag

    cold = _mirror(tmp_path / "instance-b", remote)
    asyncio.run(cold.refresh_from_remote())
    cold_settings = cold.settings
    assert db.get_published(cold_settings.db_path)["language"] == "hi"
    assert not (cold_settings.static_dir / "audio" / "abc" / "morning.mp3").exists()
    assert (cold_settings.static_dir / "audio" / "abc" / "night.mp3").read_bytes() == b"ID3-night-audio"


def test_refresh_skips_download_when_etag_is_unchanged(tmp_path: Path) -> None:
    remote = FakeRemote()
    warm = _mirror(tmp_path / "instance-a", remote)
    _seed_local_state(warm)
    asyncio.run(warm.persist_to_remote())

    cold = _mirror(tmp_path / "instance-b", remote)
    downloads = {"count": 0}
    original_download = cold._download

    async def counting_download(url: str) -> bytes:
        downloads["count"] += 1
        return await original_download(url)

    cold._download = counting_download  # type: ignore[method-assign]
    asyncio.run(cold.refresh_from_remote())
    first_count = downloads["count"]
    assert first_count >= 1
    asyncio.run(cold.refresh_from_remote())  # same DB etag -> no downloads at all
    assert downloads["count"] == first_count


def test_api_only_refresh_skips_media_downloads(tmp_path: Path) -> None:
    """Binding/parse latency: API hydration fetches the DB but not all strip/audio blobs."""
    remote = FakeRemote()
    warm = _mirror(tmp_path / "instance-a", remote)
    _seed_local_state(warm)
    asyncio.run(warm.persist_to_remote())

    cold = _mirror(tmp_path / "instance-b", remote)
    asyncio.run(cold.refresh_from_remote(include_static=False))
    assert db.get_published(cold.settings.db_path)["id"] == "rx_1"
    # DB is hydrated...
    assert (cold.settings.static_dir / "strips" / "med-1.jpg").exists() is False
    # ...but a subsequent bind can save one new image without downloading the rest or
    # deleting un-hydrated remote media.
    (cold.settings.static_dir / "strips").mkdir(parents=True, exist_ok=True)
    (cold.settings.static_dir / "strips" / "med-2.jpg").write_bytes(b"new-strip")
    asyncio.run(cold.persist_to_remote())
    assert remote.objects[f"{STATIC_PREFIX}strips/med-2.jpg"][0] == b"new-strip"
    assert f"{STATIC_PREFIX}strips/med-1.jpg" in remote.objects  # not considered stale
    assert f"{STATIC_PREFIX}audio/abc/morning.mp3" in remote.objects


def test_cold_refresh_uses_head_blob_when_list_misses_db(tmp_path: Path) -> None:
    """Regression: a cold instance must not serve an empty DB if list misses the DB blob."""
    remote = FakeRemote()
    warm = _mirror(tmp_path / "instance-a", remote)
    _seed_local_state(warm)
    asyncio.run(warm.persist_to_remote())

    remote.hide_db_from_list = True  # simulate transient list miss/eventual consistency
    cold = _mirror(tmp_path / "instance-b", remote)
    asyncio.run(cold.refresh_from_remote())
    assert db.get_published(cold.settings.db_path)["id"] == "rx_1"
    assert (cold.settings.static_dir / "strips" / "med-1.jpg").read_bytes() == b"strip-photo-bytes"


def test_remote_clear_resets_mirror(tmp_path: Path) -> None:
    remote = FakeRemote()
    warm = _mirror(tmp_path / "instance-a", remote)
    _seed_local_state(warm)
    asyncio.run(warm.persist_to_remote())
    assert db.get_published(warm.settings.db_path) is not None

    remote.objects.clear()
    asyncio.run(warm.refresh_from_remote())
    assert db.get_published(warm.settings.db_path) is None
    assert not (warm.settings.static_dir / "strips" / "med-1.jpg").exists()
    # Empty schema still exists so requests work instead of crashing on missing tables.
    with db.connection(warm.settings.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM prescriptions").fetchone()[0] == 0
