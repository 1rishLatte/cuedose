"""Generate real spoken demo clips with ElevenLabs (premade stock voice, no cloning).

Replaces the synthesised tone cues in:
  backend/seed_assets/audio/{en,hi,ta}/{morning,noon,night,match_confirm,mismatch_warn}.mp3
  frontend/public/demo/audio/{en,hi,ta}/...

Usage (uses ELEVENLABS_API_KEY from backend/.env):
  backend/.venv/Scripts/python.exe backend/scripts/generate_elevenlabs_demo_audio.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from config import Settings  # noqa: E402
from services.voice_scripts import CLIPS, LANGUAGES, build_scripts  # noqa: E402
from services.voice_service import VoiceService  # noqa: E402

FRONTEND_DEMO_AUDIO = BACKEND_DIR.parent / "frontend" / "public" / "demo" / "audio"
SEED_AUDIO = BACKEND_DIR / "seed_assets" / "audio"

# Must match the deterministic demo regimen in main.py / frontend/lib/demoData.ts
DEMO_MEDS = [
    {"name": "Telma 40", "morning": 1, "noon": 0, "night": 0, "meal_timing": "before_food"},
    {"name": "Dolo 650", "morning": 0, "noon": 1, "night": 0, "meal_timing": "after_food"},
    {"name": "Glycomet GP 1", "morning": 0, "noon": 0, "night": 0.5, "meal_timing": "with_food"},
]


async def main() -> None:
    settings = Settings.from_env()
    if not settings.elevenlabs_configured:
        raise SystemExit("ELEVENLABS_API_KEY is not configured in backend/.env")
    service = VoiceService(settings)
    voice_id = await service._resolve_sample_voice()
    print(f"Using ElevenLabs premade voice: {voice_id[:4]}… (id hidden)")
    total = 0
    for language in LANGUAGES:
        scripts = build_scripts(DEMO_MEDS, language)
        for index, clip in enumerate(CLIPS):
            audio = await service._tts(voice_id, scripts[clip])
            for dest in (
                SEED_AUDIO / language / f"{clip}.mp3",
                FRONTEND_DEMO_AUDIO / language / f"{clip}.mp3",
            ):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(audio)
            total += 1
            print(f"  {language}/{clip}.mp3  {len(audio)} bytes")
            if index < len(CLIPS) - 1 or language != LANGUAGES[-1]:
                await asyncio.sleep(0.45)
    print(f"Done — {total} spoken ElevenLabs demo clips written.")


if __name__ == "__main__":
    asyncio.run(main())
