from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from config import BASE_DIR, Settings  # noqa: E402
from main import create_app  # noqa: E402


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        static_dir=tmp_path / "static",
        seed_assets_dir=BASE_DIR / "seed_assets",
        db_path=tmp_path / "cuedose-test.db",
        gemini_api_key=None,
        adaption_model_id=None,
        adaption_api_key=None,
        elevenlabs_api_key=None,
    )


@pytest.fixture
def app(settings: Settings):
    return create_app(settings)


@pytest.fixture
def client(app, settings: Settings):
    with TestClient(app) as test_client:
        yield test_client


def seed_strip_bytes(name: str = "telma_40") -> bytes:
    return (BASE_DIR / "seed_assets" / "strips" / f"{name}.png").read_bytes()


def parse_sample(client: TestClient) -> dict:
    response = client.post(
        "/api/rx/parse",
        files={"file": ("prescription.png", seed_strip_bytes("dolo_650"), "image/png")},
    )
    assert response.status_code == 200, response.text
    return response.json()


def bind_all_strips(client: TestClient, medications: list[dict], keys: list[str] | None = None) -> None:
    keys = keys or ["telma_40", "dolo_650", "glycomet_gp1"]
    colors = ["#22C55E", "#FF5A36", "#F59E0B"]
    chimes = ["soft-bell", "bright-chime", "deep-gong"]
    for index, med in enumerate(medications):
        response = client.post(
            "/api/strips/bind",
            data={
                "medication_id": med["id"],
                "ring_color": colors[index % len(colors)],
                "chime_id": chimes[index % len(chimes)],
            },
            files={"file": ("strip.png", seed_strip_bytes(keys[index % len(keys)]), "image/png")},
        )
        assert response.status_code == 200, response.text
