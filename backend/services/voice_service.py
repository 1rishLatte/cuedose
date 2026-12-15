"""Stage 4 — ElevenLabs voice cloning + content-addressed MP3 cache.

- ElevenLabs is the only real voice provider (Instant Voice Cloning +
  eleven_multilingual_v2).
- Local pre-generated cue MP3s are an explicitly labelled fallback when
  ELEVENLABS_API_KEY is absent, no voice exists yet, or any API call fails.
- Audio cache keys include a hash of the finalized scripts, so stale clips are
  never served after a plan edit.
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import uuid
from pathlib import Path
from typing import Any

import httpx

import db
from config import Settings
from services.voice_scripts import (
    CLIPS,
    LANGUAGES,
    audio_key_for,
    audio_urls_for,
    build_scripts,
    canonical_scripts,
    scripts_hash,
)


class VoiceError(RuntimeError):
    def __init__(self, message: str, *, status_code: int = 400, code: str = "voice_error") -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code


class VoiceService:
    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self._client = client
        self._sample_voice_id: str | None = None

    # ------------------------------------------------------------------ HTTP
    async def _clone_voice(self, sample_bytes: bytes, sample_mime: str, prescription_id: str) -> str:
        """ElevenLabs Instant Voice Cloning. Returns the cloned voice_id."""
        url = f"{self.settings.elevenlabs_base_url.rstrip('/')}/voices/add"
        headers = {"xi-api-key": self.settings.elevenlabs_api_key or ""}
        ext = "webm"
        if "wav" in (sample_mime or ""):
            ext = "wav"
        elif "mp4" in (sample_mime or "") or "m4a" in (sample_mime or ""):
            ext = "m4a"
        elif "mpeg" in (sample_mime or "") or "mp3" in (sample_mime or ""):
            ext = "mp3"
        data = {
            "name": f"CueDose {prescription_id[-6:]} {uuid.uuid4().hex[:5]}",
            "description": "CueDose family voice profile",
            "remove_background_noise": "true",
        }
        files = {"files": (f"sample.{ext}", sample_bytes, sample_mime or "audio/webm")}

        async def _send(client: httpx.AsyncClient) -> httpx.Response:
            return await client.post(
                url, headers=headers, data=data, files=files, timeout=self.settings.elevenlabs_timeout_s
            )

        if self._client is not None:
            response = await _send(self._client)
        else:
            async with httpx.AsyncClient() as client:
                response = await _send(client)
        if response.status_code >= 400:
            raise VoiceError(f"elevenlabs_clone_http_{response.status_code}", code="clone_failed")
        try:
            body = response.json()
        except ValueError as exc:
            raise VoiceError("elevenlabs_clone_invalid_json", code="clone_failed") from exc
        voice_id = body.get("voice_id")
        if not voice_id:
            raise VoiceError("elevenlabs_clone_missing_voice_id", code="clone_failed")
        # ElevenLabs protects voices in its Voice Library. If the uploaded sample matches
        # one (or the account otherwise needs verification), TTS on the clone is rejected
        # with voice_access_denied/captcha. Clean up and report it clearly instead of
        # storing an unusable voice id.
        if body.get("requires_verification") or body.get("library_voice_match"):
            await self._best_effort_delete_voice(str(voice_id))
            raise VoiceError(
                "cloned voice requires verification (sample matched a protected library voice or needs dashboard verification)",
                code="clone_requires_verification",
            )
        return str(voice_id)

    async def _best_effort_delete_voice(self, voice_id: str) -> None:
        url = f"{self.settings.elevenlabs_base_url.rstrip('/')}/voices/{voice_id}"
        headers = {"xi-api-key": self.settings.elevenlabs_api_key or ""}
        try:
            if self._client is not None:
                await self._client.delete(url, headers=headers, timeout=20.0)
            else:
                async with httpx.AsyncClient() as client:
                    await client.delete(url, headers=headers, timeout=20.0)
        except Exception:
            pass

    async def _tts(self, voice_id: str, text: str) -> bytes:
        """Synthesize one MP3 clip with ElevenLabs multilingual v2."""
        url = f"{self.settings.elevenlabs_base_url.rstrip('/')}/text-to-speech/{voice_id}"
        headers = {
            "xi-api-key": self.settings.elevenlabs_api_key or "",
            "Accept": "audio/mpeg",
            "Content-Type": "application/json",
        }
        payload = {
            "text": text,
            "model_id": self.settings.elevenlabs_model_id,
            "voice_settings": {
                "stability": 0.55,
                "similarity_boost": 0.8,
                "style": 0.0,
                "use_speaker_boost": True,
            },
        }
        params = {"output_format": "mp3_44100_128"}

        async def _send(client: httpx.AsyncClient) -> httpx.Response:
            return await client.post(
                url,
                params=params,
                headers=headers,
                json=payload,
                timeout=self.settings.elevenlabs_timeout_s,
            )

        # ElevenLabs plans enforce concurrency/rate limits (HTTP 429) when several TTS
        # requests fire at once. Retry rate-limit/5xx responses with short backoff.
        max_attempts = 3
        response: httpx.Response | None = None
        for attempt in range(max_attempts):
            try:
                if self._client is not None:
                    response = await _send(self._client)
                else:
                    async with httpx.AsyncClient() as client:
                        response = await _send(client)
            except httpx.HTTPError as exc:
                if attempt >= max_attempts - 1:
                    raise VoiceError(
                        f"elevenlabs_tts_network_error: {type(exc).__name__}", code="tts_failed"
                    ) from exc
                await asyncio.sleep(1.2 * (attempt + 1))
                continue

            if response.status_code == 429 or response.status_code >= 500:
                if attempt < max_attempts - 1:
                    try:
                        retry_after = float(response.headers.get("retry-after", "0") or 0)
                    except ValueError:
                        retry_after = 0.0
                    delay = min(6.0, max(retry_after, 1.5 * (attempt + 1)))
                    await asyncio.sleep(delay)
                    continue
            break

        assert response is not None
        if response.status_code >= 400:
            detail = ""
            try:
                error_body = response.json()
                error_detail = error_body.get("detail") if isinstance(error_body, dict) else None
                if isinstance(error_detail, dict):
                    message = error_detail.get("message") or error_detail.get("code") or ""
                    if message:
                        detail = f" ({str(message)[:160]})"
                elif isinstance(error_detail, str) and error_detail:
                    detail = f" ({error_detail[:160]})"
            except Exception:
                pass
            raise VoiceError(f"elevenlabs_tts_http_{response.status_code}{detail}", code="tts_failed")
        body = response.content
        if not body or len(body) < 512:
            raise VoiceError("elevenlabs_tts_empty_audio", code="tts_failed")
        return body

    # --------------------------------------------------------------- helpers
    def _load_voice_context(self, prescription_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        prescription = db.get_prescription(self.settings.db_path, prescription_id)
        if prescription is None:
            raise VoiceError("prescription not found", status_code=404, code="not_found")
        meds = db.get_medications(self.settings.db_path, prescription_id)
        if not meds:
            raise VoiceError("prescription has no medications", status_code=409, code="empty_plan")
        return prescription, meds

    def _update_prescription_audio(
        self,
        prescription_id: str,
        *,
        language: str,
        provider: str,
        model: str | None,
        audio_key: str,
        audio_urls: dict[str, str],
    ) -> None:
        with db.connection(self.settings.db_path) as conn:
            conn.execute(
                """
                UPDATE prescriptions
                SET language = ?, voice_provider = ?, voice_model = ?, audio_key = ?, audio_urls_json = ?
                WHERE id = ?
                """,
                (language, provider, model, audio_key, json.dumps(audio_urls), prescription_id),
            )

    def _save_voice_id(self, prescription_id: str, voice_id: str) -> None:
        with db.connection(self.settings.db_path) as conn:
            conn.execute(
                "UPDATE prescriptions SET voice_id = ? WHERE id = ?",
                (voice_id, prescription_id),
            )

    def _record_run(
        self,
        *,
        audio_key: str,
        prescription_id: str,
        language: str,
        provider: str,
        voice_id: str | None,
        scripts: dict[str, str],
        audio_urls: dict[str, str],
    ) -> None:
        with db.connection(self.settings.db_path) as conn:
            conn.execute(
                """
                INSERT INTO voice_runs (
                    audio_key, prescription_id, language, provider, voice_id,
                    scripts_hash, scripts_json, audio_urls_json, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)
                ON CONFLICT(audio_key) DO UPDATE SET
                    provider = excluded.provider,
                    voice_id = excluded.voice_id,
                    scripts_json = excluded.scripts_json,
                    audio_urls_json = excluded.audio_urls_json,
                    status = 'ready'
                """,
                (
                    audio_key,
                    prescription_id,
                    language,
                    provider,
                    voice_id,
                    scripts_hash(scripts),
                    canonical_scripts(scripts),
                    json.dumps(audio_urls),
                    db.utcnow(),
                ),
            )

    def _audio_files_ready(self, audio_key: str) -> bool:
        folder = self.settings.static_dir / "audio" / audio_key
        return all((folder / f"{clip}.mp3").is_file() for clip in CLIPS)

    def _find_reusable_run(
        self, prescription_id: str, language: str, current_hash: str
    ) -> dict[str, Any] | None:
        with db.connection(self.settings.db_path) as conn:
            row = conn.execute(
                """
                SELECT * FROM voice_runs
                WHERE prescription_id = ? AND language = ? AND scripts_hash = ? AND status = 'ready'
                ORDER BY created_at DESC LIMIT 1
                """,
                (prescription_id, language, current_hash),
            ).fetchone()
        if not row:
            return None
        run = dict(row)
        if self._audio_files_ready(run["audio_key"]):
            return run
        return None

    def _copy_local_cues(self, language: str, audio_key: str) -> dict[str, str]:
        source = self.settings.seed_assets_dir / "audio" / language
        target = self.settings.static_dir / "audio" / audio_key
        target.mkdir(parents=True, exist_ok=True)
        for clip in CLIPS:
            src = source / f"{clip}.mp3"
            if not src.is_file():
                raise VoiceError(
                    f"missing local cue asset: {language}/{clip}.mp3",
                    status_code=500,
                    code="cue_assets_missing",
                )
            shutil.copyfile(src, target / f"{clip}.mp3")
        return audio_urls_for(audio_key)

    def _use_local_cues(
        self,
        *,
        prescription_id: str,
        language: str,
        scripts: dict[str, str],
        reason: str | None,
    ) -> dict[str, Any]:
        audio_key = audio_key_for(scripts, language, None, None, provider="local_cue")
        reused = self._audio_files_ready(audio_key)
        audio_urls = (
            audio_urls_for(audio_key) if reused else self._copy_local_cues(language, audio_key)
        )
        self._record_run(
            audio_key=audio_key,
            prescription_id=prescription_id,
            language=language,
            provider="local_cue",
            voice_id=None,
            scripts=scripts,
            audio_urls=audio_urls,
        )
        self._update_prescription_audio(
            prescription_id,
            language=language,
            provider="local_cue",
            model="cue-v1",
            audio_key=audio_key,
            audio_urls=audio_urls,
        )
        return {
            "prescription_id": prescription_id,
            "language": language,
            "provider": "local_cue",
            "audio_key": audio_key,
            "audio_urls": audio_urls,
            "cached": reused,
            "fallback_reason": reason,
        }

    async def _resolve_sample_voice(self) -> str:
        """Pick a real ElevenLabs premade voice for the 'Use Sample Voice' shortcut."""
        if self.settings.elevenlabs_sample_voice_id:
            return self.settings.elevenlabs_sample_voice_id
        if self._sample_voice_id:
            return self._sample_voice_id
        url = f"{self.settings.elevenlabs_base_url.rstrip('/')}/voices"
        headers = {"xi-api-key": self.settings.elevenlabs_api_key or ""}
        try:
            if self._client is not None:
                response = await self._client.get(url, headers=headers, timeout=25.0)
            else:
                async with httpx.AsyncClient() as client:
                    response = await client.get(url, headers=headers, timeout=25.0)
        except httpx.HTTPError as exc:
            raise VoiceError(f"elevenlabs_voices_network_error: {type(exc).__name__}", code="sample_voice_failed") from exc
        if response.status_code >= 400:
            raise VoiceError(f"elevenlabs_voices_http_{response.status_code}", code="sample_voice_failed")
        try:
            voices = response.json().get("voices") or []
        except ValueError as exc:
            raise VoiceError("elevenlabs_voices_invalid_json", code="sample_voice_failed") from exc
        premade = next((v for v in voices if v.get("category") == "premade" and v.get("voice_id")), None)
        chosen = premade or next((v for v in voices if v.get("voice_id")), None)
        if not chosen:
            raise VoiceError("elevenlabs_no_voices_available", code="sample_voice_failed")
        self._sample_voice_id = str(chosen["voice_id"])
        return self._sample_voice_id

    def _return_reusable(self, reusable: dict[str, Any], prescription_id: str, language: str) -> dict[str, Any]:
        audio_urls = json.loads(reusable["audio_urls_json"])
        provider = reusable["provider"]
        self._update_prescription_audio(
            prescription_id,
            language=language,
            provider=provider,
            model=self.settings.elevenlabs_model_id if provider == "elevenlabs" else "cue-v1",
            audio_key=reusable["audio_key"],
            audio_urls=audio_urls,
        )
        return {
            "prescription_id": prescription_id,
            "language": language,
            "provider": provider,
            "audio_key": reusable["audio_key"],
            "audio_urls": audio_urls,
            "cached": True,
            "fallback_reason": None,
        }

    async def _synthesize_with_voice(
        self,
        *,
        prescription_id: str,
        language: str,
        scripts: dict[str, str],
        voice_id: str,
    ) -> dict[str, Any]:
        """Synthesize five clips with an ElevenLabs voice_id, or fall back to labelled local cues."""
        model_id = self.settings.elevenlabs_model_id
        audio_key = audio_key_for(scripts, language, voice_id, model_id, provider="elevenlabs")

        if self._audio_files_ready(audio_key):
            audio_urls = audio_urls_for(audio_key)
            self._record_run(
                audio_key=audio_key,
                prescription_id=prescription_id,
                language=language,
                provider="elevenlabs",
                voice_id=voice_id,
                scripts=scripts,
                audio_urls=audio_urls,
            )
            self._update_prescription_audio(
                prescription_id,
                language=language,
                provider="elevenlabs",
                model=model_id,
                audio_key=audio_key,
                audio_urls=audio_urls,
            )
            return {
                "prescription_id": prescription_id,
                "language": language,
                "provider": "elevenlabs",
                "audio_key": audio_key,
                "audio_urls": audio_urls,
                "cached": True,
                "fallback_reason": None,
            }

        temp_dir = self.settings.static_dir / "audio" / f".tmp_{uuid.uuid4().hex}"
        temp_dir.mkdir(parents=True, exist_ok=True)
        try:
            # Sequential with a short gap: stays under ElevenLabs concurrency limits on
            # free/creator plans (5 simultaneous requests triggered HTTP 429).
            for index, clip in enumerate(CLIPS):
                content = await self._tts(voice_id, scripts[clip])
                (temp_dir / f"{clip}.mp3").write_bytes(content)
                if index < len(CLIPS) - 1:
                    await asyncio.sleep(0.4)
            target_dir = self.settings.static_dir / "audio" / audio_key
            if target_dir.exists():
                shutil.rmtree(target_dir, ignore_errors=True)
            os.replace(temp_dir, target_dir)
        except (VoiceError, httpx.HTTPError, OSError) as exc:
            shutil.rmtree(temp_dir, ignore_errors=True)
            return self._use_local_cues(
                prescription_id=prescription_id,
                language=language,
                scripts=scripts,
                reason=f"elevenlabs_tts_failed: {exc}",
            )

        audio_urls = audio_urls_for(audio_key)
        self._record_run(
            audio_key=audio_key,
            prescription_id=prescription_id,
            language=language,
            provider="elevenlabs",
            voice_id=voice_id,
            scripts=scripts,
            audio_urls=audio_urls,
        )
        self._update_prescription_audio(
            prescription_id,
            language=language,
            provider="elevenlabs",
            model=model_id,
            audio_key=audio_key,
            audio_urls=audio_urls,
        )
        return {
            "prescription_id": prescription_id,
            "language": language,
            "provider": "elevenlabs",
            "audio_key": audio_key,
            "audio_urls": audio_urls,
            "cached": False,
            "fallback_reason": None,
        }

    def seed_pregenerated_audio(self, prescription_id: str) -> None:
        """Install the committed spoken demo clips for all languages (fast, no API calls).

        Used by /api/demo/seed-or-reset even when ElevenLabs keys are configured, so
        resets stay deterministic and never consume TTS credits.
        """
        _, meds = self._load_voice_context(prescription_id)
        for language in LANGUAGES:
            scripts = build_scripts(meds, language)
            self._use_local_cues(
                prescription_id=prescription_id,
                language=language,
                scripts=scripts,
                reason="pre_generated_demo_clips",
            )

    # --------------------------------------------------------------- public
    async def clone_and_synthesize(
        self,
        prescription_id: str,
        language: str,
        *,
        sample_bytes: bytes | None = None,
        sample_mime: str | None = None,
        use_sample: bool = False,
        allow_reuse_run: bool = True,
    ) -> dict[str, Any]:
        if language not in LANGUAGES:
            raise VoiceError("language must be one of ta, hi, en", status_code=422, code="bad_language")
        prescription, meds = self._load_voice_context(prescription_id)
        scripts = build_scripts(meds, language)
        current_hash = scripts_hash(scripts)
        configured = self.settings.elevenlabs_configured

        # "Use Sample Voice" shortcut: with a key, synthesize using a real ElevenLabs
        # premade voice (clearly cached like any other ElevenLabs run); without a key it
        # still works via labelled local cue audio.
        if use_sample:
            if not configured:
                return self._use_local_cues(
                    prescription_id=prescription_id,
                    language=language,
                    scripts=scripts,
                    reason="ELEVENLABS_API_KEY not configured; local cue audio used",
                )
            try:
                sample_voice_id = await self._resolve_sample_voice()
            except (VoiceError, httpx.HTTPError) as exc:
                return self._use_local_cues(
                    prescription_id=prescription_id,
                    language=language,
                    scripts=scripts,
                    reason=f"elevenlabs_sample_voice_failed: {exc}",
                )
            # Keep any previously cloned family voice; only seed a stock voice id when none exists.
            if not prescription.get("voice_id"):
                self._save_voice_id(prescription_id, sample_voice_id)
            return await self._synthesize_with_voice(
                prescription_id=prescription_id,
                language=language,
                scripts=scripts,
                voice_id=sample_voice_id,
            )

        if not configured:
            return self._use_local_cues(
                prescription_id=prescription_id,
                language=language,
                scripts=scripts,
                reason="ELEVENLABS_API_KEY not configured; local cue audio used",
            )

        voice_id: str | None = prescription.get("voice_id")

        if sample_bytes:
            # A fresh recording is an explicit request for a new clone. Never let an older
            # cached cue/voice run (e.g. seeded demo audio) short-circuit the clone.
            try:
                voice_id = await self._clone_voice(
                    sample_bytes, sample_mime or "audio/webm", prescription_id
                )
                self._save_voice_id(prescription_id, voice_id)
            except (VoiceError, httpx.HTTPError) as exc:
                return self._use_local_cues(
                    prescription_id=prescription_id,
                    language=language,
                    scripts=scripts,
                    reason=f"elevenlabs_clone_failed: {exc}",
                )
        elif allow_reuse_run:
            reusable = self._find_reusable_run(prescription_id, language, current_hash)
            if reusable is not None and (reusable["provider"] == "elevenlabs" or not voice_id):
                return self._return_reusable(reusable, prescription_id, language)

        if not voice_id:
            return self._use_local_cues(
                prescription_id=prescription_id,
                language=language,
                scripts=scripts,
                reason="no_voice_recording_available; local cue audio used",
            )

        return await self._synthesize_with_voice(
            prescription_id=prescription_id,
            language=language,
            scripts=scripts,
            voice_id=voice_id,
        )

    async def ensure_audio(self, prescription_id: str, language: str | None = None) -> dict[str, Any]:
        """Guarantee audio matching the current finalized scripts before publishing."""
        prescription, meds = self._load_voice_context(prescription_id)
        target_language = language or prescription.get("language") or "en"
        scripts = build_scripts(meds, target_language)
        current_hash = scripts_hash(scripts)
        reusable = self._find_reusable_run(prescription_id, target_language, current_hash)
        if reusable is not None:
            # Prefer a real ElevenLabs run when a cloned voice exists and the key is available.
            worth_upgrading = (
                reusable["provider"] == "local_cue"
                and self.settings.elevenlabs_configured
                and bool(prescription.get("voice_id"))
            )
            if not worth_upgrading:
                return self._return_reusable(reusable, prescription_id, target_language)
        return await self.clone_and_synthesize(
            prescription_id,
            target_language,
            use_sample=False,
            allow_reuse_run=False,
        )
