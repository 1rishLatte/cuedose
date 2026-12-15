"""Configuration for CueDose backend.

All providers are optional. Each stage reports which provider actually ran so
fallbacks are never silent.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


@dataclass
class Settings:
    base_dir: Path = BASE_DIR
    static_dir: Path = BASE_DIR / "static"
    seed_assets_dir: Path = BASE_DIR / "seed_assets"
    db_path: Path = BASE_DIR / "cuedose.db"

    gemini_api_key: str | None = None
    # 3.1-flash-lite was the fastest reliable vision model in the Dec 2026 benchmark
    # (3.5-flash-lite intermittently 503s; 3.6/3.5-flash timed out on image input).
    gemini_model: str = "gemini-3.1-flash-lite"
    # Tried in order if the primary model is overloaded (429/5xx) or retired (404).
    gemini_fallback_models: tuple[str, ...] = ("gemini-3.5-flash-lite",)
    gemini_endpoint: str = "https://generativelanguage.googleapis.com/v1beta"
    gemini_timeout_s: float = 14.0
    gemini_total_timeout_s: float = 32.0
    verify_timeout_s: float = 12.0

    adaption_model_id: str | None = None
    adaption_api_key: str | None = None
    adaption_dataset_id: str | None = None
    adaption_api_base_url: str = "https://api.adaption.ai/v1"
    adaption_timeout_s: float = 20.0

    elevenlabs_api_key: str | None = None
    elevenlabs_model_id: str = "eleven_multilingual_v2"
    elevenlabs_sample_voice_id: str | None = None
    elevenlabs_base_url: str = "https://api.elevenlabs.io/v1"
    elevenlabs_timeout_s: float = 45.0

    cors_origins: str = "*"
    # Enabled automatically on Vercel when a Blob store is connected (BLOB_READ_WRITE_TOKEN).
    blob_sync_enabled: bool = False

    @classmethod
    def from_env(cls, env_file: Path | str | None = None, **overrides: Any) -> "Settings":
        path = Path(env_file) if env_file else BASE_DIR / ".env"
        if path.exists():
            load_dotenv(path, override=False)

        # Hosted deployments (Docker/Render/Railway) can point runtime SQLite + media
        # at a persistent disk while seed fixture assets stay in the repo.
        data_dir_env = _clean(os.getenv("CUEDOSE_DATA_DIR"))
        data_dir = Path(data_dir_env) if data_dir_env else None
        # Deterministic keyless mode for automated tests/CI even when backend/.env has live keys.
        force_keyless = (os.getenv("CUEDOSE_KEYLESS") or "").strip().lower() in {"1", "true", "yes", "on"}

        settings = cls(
            static_dir=(data_dir / "static") if data_dir else BASE_DIR / "static",
            db_path=(data_dir / "cuedose.db") if data_dir else BASE_DIR / "cuedose.db",
            gemini_api_key=None if force_keyless else _clean(os.getenv("GEMINI_API_KEY")),
            gemini_model=_clean(os.getenv("GEMINI_MODEL")) or "gemini-3.1-flash-lite",
            gemini_fallback_models=tuple(
                item.strip()
                for item in (
                    _clean(os.getenv("GEMINI_FALLBACK_MODELS"))
                    or "gemini-3.5-flash-lite"
                ).split(",")
                if item.strip()
            ),
            gemini_endpoint=_clean(os.getenv("GEMINI_ENDPOINT"))
            or "https://generativelanguage.googleapis.com/v1beta",
            gemini_timeout_s=float(os.getenv("GEMINI_TIMEOUT_S", "14")),
            gemini_total_timeout_s=float(os.getenv("GEMINI_TOTAL_TIMEOUT_S", "32")),
            verify_timeout_s=float(os.getenv("VERIFY_TIMEOUT_S", "12")),
            adaption_model_id=None if force_keyless else _clean(os.getenv("ADAPTION_MODEL_ID")),
            adaption_api_key=None if force_keyless else _clean(os.getenv("ADAPTION_API_KEY")),
            adaption_dataset_id=None if force_keyless else _clean(os.getenv("ADAPTION_DATASET_ID")),
            adaption_api_base_url=_clean(os.getenv("ADAPTION_API_BASE_URL"))
            or "https://api.adaption.ai/v1",
            adaption_timeout_s=float(os.getenv("ADAPTION_TIMEOUT_S", "20")),
            elevenlabs_api_key=None if force_keyless else _clean(os.getenv("ELEVENLABS_API_KEY")),
            elevenlabs_model_id=_clean(os.getenv("ELEVENLABS_MODEL_ID"))
            or "eleven_multilingual_v2",
            elevenlabs_sample_voice_id=_clean(os.getenv("ELEVENLABS_SAMPLE_VOICE_ID")),
            elevenlabs_base_url=_clean(os.getenv("ELEVENLABS_BASE_URL"))
            or "https://api.elevenlabs.io/v1",
            elevenlabs_timeout_s=float(os.getenv("ELEVENLABS_TIMEOUT_S", "45")),
            cors_origins=_clean(os.getenv("CUEDOSE_CORS_ORIGINS")) or "*",
            blob_sync_enabled=bool(_clean(os.getenv("BLOB_READ_WRITE_TOKEN"))),
        )
        return replace(settings, **overrides) if overrides else settings

    def ensure_dirs(self) -> None:
        self.static_dir.mkdir(parents=True, exist_ok=True)
        (self.static_dir / "strips").mkdir(parents=True, exist_ok=True)
        (self.static_dir / "audio").mkdir(parents=True, exist_ok=True)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

    @property
    def gemini_configured(self) -> bool:
        return bool(self.gemini_api_key)

    @property
    def adaption_configured(self) -> bool:
        return bool(self.adaption_model_id and self.adaption_api_key)

    @property
    def elevenlabs_configured(self) -> bool:
        return bool(self.elevenlabs_api_key)

    @property
    def extractor_name(self) -> str:
        return "gemini" if self.gemini_configured else "sample_fixture"

    @property
    def analyzer_name(self) -> str:
        return "adaption" if self.adaption_configured else "rules"

    @property
    def voice_provider_name(self) -> str:
        return "elevenlabs" if self.elevenlabs_configured else "local_cue"

    def capabilities(self) -> dict[str, Any]:
        return {
            "extractor": {
                "name": "gemini",
                "model": self.gemini_model,
                "configured": self.gemini_configured,
                "fallback": "sample_fixture",
            },
            "analyzer": {
                "name": "adaption",
                "model": self.adaption_model_id,
                "configured": self.adaption_configured,
                "fallback": "rules",
            },
            "voice": {
                "name": "elevenlabs",
                "model": self.elevenlabs_model_id,
                "configured": self.elevenlabs_configured,
                "fallback": "local_cue",
            },
        }
