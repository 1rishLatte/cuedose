# Demo audio clips

The 15 clips in `backend/seed_assets/audio/{en,hi,ta}/` (and their copies in `frontend/public/demo/audio/`) are **real spoken instructions generated with ElevenLabs** using a premade stock voice (`eleven_multilingual_v2`, `mp3_44100_128`) on 2026-12-15. They are pre-generated demo speech — **not** a cloned family voice — and are used as the offline / keyless fallback so audio playback is always spoken instructions rather than tones.

Regenerate them with a configured `ELEVENLABS_API_KEY`:

```powershell
backend/.venv/Scripts/python.exe backend/scripts/generate_elevenlabs_demo_audio.py
```

The `local_cue` provider label in the API refers to these pre-cached clips. Live cloned family voices are only created through `POST /api/voice/clone` with the FastAPI backend and an ElevenLabs key (and are cached separately under `backend/static/audio/{audio_key}/`).

`backend/scripts/generate_demo_assets.py` preserves existing spoken clips by default and only writes synthesised fallback cues when a clip is missing (or when run with `--force-cues`).
