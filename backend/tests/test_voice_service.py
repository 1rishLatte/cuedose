from __future__ import annotations

import asyncio
from pathlib import Path

import httpx
import pytest

from config import BASE_DIR, Settings
from services.voice_service import VoiceError, VoiceService


def _settings(tmp_path: Path) -> Settings:
    return Settings(
        static_dir=tmp_path / "static",
        seed_assets_dir=BASE_DIR / "seed_assets",
        db_path=tmp_path / "cuedose-test.db",
        elevenlabs_api_key="test-eleven-key",
        elevenlabs_model_id="eleven_multilingual_v2",
    )


def test_clone_voice_accepts_non_library_sample(tmp_path: Path) -> None:
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, request.url.path))
        if request.method == "POST" and request.url.path == "/v1/voices/add":
            assert request.headers["xi-api-key"] == "test-eleven-key"
            return httpx.Response(200, json={"voice_id": "voice_good_1", "requires_verification": False})
        return httpx.Response(404)

    async def run() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            service = VoiceService(_settings(tmp_path), client=client)
            return await service._clone_voice(b"RIFF-sample-bytes", "audio/wav", "rx_test")

    voice_id = asyncio.run(run())
    assert voice_id == "voice_good_1"
    assert [c for c in calls if c[0] == "DELETE"] == []


def test_clone_voice_requiring_verification_is_cleaned_up_and_reported(tmp_path: Path) -> None:
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.method, request.url.path))
        if request.method == "POST" and request.url.path == "/v1/voices/add":
            return httpx.Response(
                200,
                json={
                    "voice_id": "voice_protected_1",
                    "requires_verification": True,
                    "library_voice_match": {"library_voice_id": "lib_1", "public_owner_id": "owner_1"},
                },
            )
        if request.method == "DELETE" and request.url.path == "/v1/voices/voice_protected_1":
            return httpx.Response(200, json={"status": "ok"})
        return httpx.Response(404)

    async def run() -> VoiceError:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            service = VoiceService(_settings(tmp_path), client=client)
            with pytest.raises(VoiceError) as excinfo:
                await service._clone_voice(b"RIFF-sample-bytes", "audio/wav", "rx_test")
            return excinfo.value

    error = asyncio.run(run())
    assert error.code == "clone_requires_verification"
    assert "verification" in str(error).lower()
    # The unusable cloned voice must not be left behind in the account.
    assert ("DELETE", "/v1/voices/voice_protected_1") in calls


def test_resolve_sample_voice_picks_first_premade_voice(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/voices":
            return httpx.Response(
                200,
                json={
                    "voices": [
                        {"voice_id": "cloned_x", "category": "cloned"},
                        {"voice_id": "premade_1", "category": "premade"},
                        {"voice_id": "premade_2", "category": "premade"},
                    ]
                },
            )
        return httpx.Response(404)

    async def run() -> str:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            service = VoiceService(_settings(tmp_path), client=client)
            first = await service._resolve_sample_voice()
            second = await service._resolve_sample_voice()  # in-memory cached
            assert first == second == "premade_1"
            return first

    assert asyncio.run(run()) == "premade_1"
