"""CueDose FastAPI backend.

Keyless-first: every AI stage has an explicit, labelled fallback. Adding
GEMINI_API_KEY / ADAPTION_MODEL_ID+ADAPTION_API_KEY / ELEVENLABS_API_KEY in
`.env` switches providers without code changes.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import re
import secrets
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError

import db
from config import Settings
from schemas import (
    ActivateRequest,
    AnalysisMeta,
    AudioUrls,
    HandoffCreateRequest,
    HandoffCreateResponse,
    HealthResponse,
    MedicationPatch,
    PlanMedicationOut,
    PlanResponse,
    RxMedicationOut,
    RxParseResponse,
    StripBindResponse,
    VerifyStripResponse,
    VoiceCloneResponse,
)
from services.blob_sync import BlobMirror
from services.gemini_extractor import ExtractionError
from services.rx_parser import RxPipeline, new_prescription_id, save_draft
from services.safety_rules import ALLOWED_CHIMES, build_safety_warning
from services.strip_verifier import StripVerificationError, StripVerifier
from services.voice_scripts import LANGUAGES
from services.voice_service import VoiceError, VoiceService

MAX_IMAGE_BYTES = 12 * 1024 * 1024
MAX_AUDIO_BYTES = 25 * 1024 * 1024
HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")

DEMO_PRESCRIPTION_ID = "demo-rx-001"
DEMO_MED_IDS = ["med-telma-40", "med-dolo-650", "med-glycomet-gp1"]
DEMO_STRIP_KEYS = ["telma_40", "dolo_650", "glycomet_gp1"]
HANDOFF_TTL_HOURS = 24

logger = logging.getLogger("cuedose")


def _error(status_code: int, code: str, message: str, **extra: Any) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail={"code": code, "message": message, **extra},
    )


def _validate_image(data: bytes) -> Image.Image:
    if not data:
        raise _error(400, "empty_file", "Uploaded image is empty.")
    try:
        image = Image.open(io.BytesIO(data))
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.load()
        return image
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise _error(400, "invalid_image", "Uploaded file is not a readable image.") from exc


def _analysis_meta(prescription: dict[str, Any], meds: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "extractor": prescription["extractor"] or "sample_fixture",
        "extractor_model": prescription["extractor_model"],
        "analyzer": prescription["analyzer"] or "rules",
        "analyzer_version": prescription["analyzer_version"] or "rules-v1",
        "used_fallback": bool(prescription["used_fallback"]),
        "fallback_reason": prescription["fallback_reason"],
        "needs_review": any(bool(m["needs_review"]) for m in meds),
        "voice_provider": prescription.get("voice_provider"),
    }


def _rx_response(settings: Settings, prescription_id: str) -> dict[str, Any]:
    prescription = db.get_prescription(settings.db_path, prescription_id)
    if prescription is None:
        raise _error(404, "not_found", "Prescription not found.")
    meds = db.get_medications(settings.db_path, prescription_id)
    return RxParseResponse(
        prescription_id=prescription_id,
        medications=[RxMedicationOut(**db.rx_med_from_row(m)) for m in meds],
        analysis=AnalysisMeta(**_analysis_meta(prescription, meds)),
    ).model_dump()


def _plan_response(settings: Settings, prescription_id: str) -> dict[str, Any]:
    prescription = db.get_prescription(settings.db_path, prescription_id)
    if prescription is None:
        raise _error(404, "not_found", "Prescription not found.")
    meds = db.get_medications(settings.db_path, prescription_id)
    audio_urls = db.parse_json(prescription.get("audio_urls_json"), None)
    if not audio_urls or not prescription.get("audio_key"):
        raise _error(409, "audio_not_ready", "Voice audio has not been prepared for this plan.")
    return PlanResponse(
        prescription_id=prescription["id"],
        language=prescription["language"] or "en",
        medications=[PlanMedicationOut(**db.plan_med_from_row(m)) for m in meds],
        audio_urls=AudioUrls(**audio_urls),
        voice_provider=prescription.get("voice_provider") or "local_cue",
        audio_key=prescription["audio_key"],
        analysis=AnalysisMeta(**_analysis_meta(prescription, meds)),
    ).model_dump()


def _safe_clear_dir(folder: Path) -> None:
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True, exist_ok=True)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    settings.ensure_dirs()
    db.init_db(settings.db_path)

    # Mounted static media must exist before StaticFiles initialises.
    (settings.static_dir / "strips").mkdir(parents=True, exist_ok=True)
    (settings.static_dir / "audio").mkdir(parents=True, exist_ok=True)

    pipeline = RxPipeline(settings)
    voice_service = VoiceService(settings)
    verifier = StripVerifier(settings)

    app = FastAPI(title="CueDose API", version="1.0.0")
    app.state.settings = settings
    app.state.pipeline = pipeline
    app.state.voice_service = voice_service
    app.state.verifier = verifier

    # Vercel serverless persistence: mirror SQLite + runtime static media to Vercel Blob.
    # Local/Docker/tests have no BLOB_READ_WRITE_TOKEN, so this block is not registered.
    if settings.blob_sync_enabled:
        blob_mirror = BlobMirror(settings)
        app.state.blob_mirror = blob_mirror

        async def _refresh_with_retry(include_static: bool = False) -> bool:
            for attempt in range(2):
                try:
                    await blob_mirror.refresh_from_remote(include_static=include_static)
                    return True
                except Exception:
                    logger.exception("blob_refresh_failed attempt=%s", attempt + 1)
                    if attempt == 0:
                        await asyncio.sleep(0.25)
            return False

        def _storage_unavailable() -> JSONResponse:
            return JSONResponse(
                status_code=503,
                content={
                    "detail": {
                        "code": "storage_unavailable",
                        "message": "Care storage is temporarily unavailable. Please try again.",
                    }
                },
            )

        @app.middleware("http")
        async def blob_persistence_middleware(request, call_next):
            path = request.url.path
            if request.method == "OPTIONS":
                return await call_next(request)
            if path.startswith("/static/"):
                if request.method in ("GET", "HEAD"):
                    if not await _refresh_with_retry(include_static=True):
                        return _storage_unavailable()
                return await call_next(request)
            if not path.startswith("/api/"):
                return await call_next(request)
            # Verification needs reference strip files; seed/reset needs complete static
            # knowledge so stale demo media can be removed. Other API calls only hydrate DB.
            needs_static = (
                path == "/api/verify/strip"
                or path == "/api/demo/seed-or-reset"
            )
            if request.method in ("GET", "HEAD"):
                if not await _refresh_with_retry(include_static=needs_static):
                    return _storage_unavailable()
                return await call_next(request)

            # Serialize mutating requests so the DB + media snapshot stays consistent.
            async with blob_mirror.write_lock:
                # Never proceed with an empty/stale DB if remote hydration failed.
                if not await _refresh_with_retry(include_static=needs_static):
                    return _storage_unavailable()
                response = await call_next(request)
                try:
                    await blob_mirror.persist_to_remote()
                except Exception:
                    logger.exception("blob_persist_failed")
                return response

    origins = ["*"] if settings.cors_origins.strip() == "*" else [
        origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()
    ]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.mount("/static", StaticFiles(directory=str(settings.static_dir)), name="static")

    async def seed_demo() -> dict[str, Any]:
        # Clear runtime data + media for a deterministic reset.
        db.clear_all(settings.db_path)
        _safe_clear_dir(settings.static_dir / "strips")
        _safe_clear_dir(settings.static_dir / "audio")

        outcome = pipeline.sample_outcome(DEMO_PRESCRIPTION_ID, fixed_ids=DEMO_MED_IDS)
        save_draft(settings.db_path, outcome)
        for med, strip_key in zip(outcome.medications, DEMO_STRIP_KEYS):
            source = settings.seed_assets_dir / "strips" / f"{strip_key}.png"
            if not source.is_file():
                raise _error(500, "seed_assets_missing", f"Missing demo strip fixture: {strip_key}")
            dest = settings.static_dir / "strips" / f"{med['id']}.png"
            shutil.copyfile(source, dest)
            with db.connection(settings.db_path) as conn:
                conn.execute(
                    "UPDATE medications SET strip_path = ?, strip_url = ? WHERE id = ?",
                    (f"strips/{med['id']}.png", f"/static/strips/{med['id']}.png", med["id"]),
                )
        with db.connection(settings.db_path) as conn:
            conn.execute(
                "UPDATE prescriptions SET status = 'published', published_at = ?, language = 'en' WHERE id = ?",
                (db.utcnow(), DEMO_PRESCRIPTION_ID),
            )

        # Copy the committed spoken ElevenLabs demo clips for every language; English is
        # published. No live TTS/cloning calls happen during seed/reset.
        try:
            voice_service.seed_pregenerated_audio(DEMO_PRESCRIPTION_ID)
            await voice_service.ensure_audio(DEMO_PRESCRIPTION_ID, "en")
        except VoiceError as exc:
            raise _error(exc.status_code, exc.code, str(exc)) from exc
        return _plan_response(settings, DEMO_PRESCRIPTION_ID)

    # ------------------------------------------------------------------ routes
    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return HealthResponse(providers=settings.capabilities()).model_dump()

    @app.post("/api/rx/parse", response_model=RxParseResponse)
    async def rx_parse(
        file: UploadFile | None = File(default=None),
        use_sample: bool = Form(False),
    ) -> dict[str, Any]:
        prescription_id = new_prescription_id()
        if use_sample:
            # Deterministic sample prescription (fixture extraction + rules) — never calls
            # Gemini/Adaption, so it is fast and works even when live keys are configured.
            outcome = pipeline.sample_outcome(prescription_id)
            save_draft(settings.db_path, outcome)
            return _rx_response(settings, prescription_id)

        image_bytes: bytes | None = None
        mime_type: str | None = None
        if file is not None:
            image_bytes = await file.read()
            if len(image_bytes) > MAX_IMAGE_BYTES:
                raise _error(413, "image_too_large", "Prescription image must be 12 MB or smaller.")
            mime_type = file.content_type
        elif settings.gemini_configured:
            raise _error(422, "file_required", "A prescription image is required when Gemini is configured.")

        try:
            outcome = await pipeline.parse(image_bytes, mime_type, prescription_id)
        except ExtractionError as exc:
            logger.warning("rx_extraction_failed: %s", str(exc)[:300])
            raise _error(
                422,
                "rx_extraction_failed",
                "Could not read this prescription photo. Retake it in good light with the full Rx visible, or use the sample prescription.",
            ) from exc
        save_draft(settings.db_path, outcome)
        return _rx_response(settings, prescription_id)

    @app.patch("/api/medications/{medication_id}", response_model=RxMedicationOut)
    async def patch_medication(medication_id: str, payload: MedicationPatch) -> dict[str, Any]:
        med = db.get_medication(settings.db_path, medication_id)
        if med is None:
            raise _error(404, "not_found", "Medication not found.")
        prescription = db.get_prescription(settings.db_path, med["prescription_id"])
        if prescription is None:
            raise _error(404, "not_found", "Prescription not found.")
        if prescription["status"] != "draft":
            raise _error(409, "not_draft", "Only draft plans can be edited. Parse a prescription first.")
        schedule = payload.schedule
        total = schedule.morning + schedule.noon + schedule.night
        needs_review = total <= 0
        dose = max(schedule.morning, schedule.noon, schedule.night) if total > 0 else 0.0
        warning = build_safety_warning(med["name"], needs_review)
        with db.connection(settings.db_path) as conn:
            conn.execute(
                """
                UPDATE medications
                SET morning = ?, noon = ?, night = ?, dose_per_intake = ?,
                    needs_review = ?, safety_warning = ?
                WHERE id = ?
                """,
                (
                    float(schedule.morning),
                    float(schedule.noon),
                    float(schedule.night),
                    float(dose),
                    1 if needs_review else 0,
                    warning,
                    medication_id,
                ),
            )
        updated = db.get_medication(settings.db_path, medication_id)
        assert updated is not None
        return RxMedicationOut(**db.rx_med_from_row(updated)).model_dump()

    @app.post("/api/strips/bind", response_model=StripBindResponse)
    async def bind_strip(
        file: UploadFile = File(...),
        medication_id: str = Form(...),
        ring_color: str = Form(...),
        chime_id: str = Form(...),
    ) -> dict[str, Any]:
        med = db.get_medication(settings.db_path, medication_id)
        if med is None:
            raise _error(404, "not_found", "Medication not found.")
        prescription = db.get_prescription(settings.db_path, med["prescription_id"])
        if prescription is None:
            raise _error(404, "not_found", "Prescription not found.")
        if prescription["status"] != "draft":
            raise _error(409, "not_draft", "Strips can only be bound to a draft plan.")
        if not HEX_COLOR_RE.match(ring_color):
            raise _error(422, "bad_ring_color", "ring_color must be a #RRGGBB hex colour.")
        if chime_id not in ALLOWED_CHIMES:
            raise _error(422, "bad_chime_id", f"chime_id must be one of {', '.join(ALLOWED_CHIMES)}.")

        data = await file.read()
        if len(data) > MAX_IMAGE_BYTES:
            raise _error(413, "image_too_large", "Strip photo must be 12 MB or smaller.")
        image = _validate_image(data)
        image.thumbnail((1400, 1400))
        relative = f"strips/{medication_id}.jpg"
        dest = settings.static_dir / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        image.save(dest, format="JPEG", quality=86, optimize=True)

        old_relative = med.get("strip_path")
        if old_relative and old_relative != relative:
            old = (settings.static_dir / old_relative).resolve()
            base = settings.static_dir.resolve()
            if base in old.parents and old.is_file():
                old.unlink(missing_ok=True)

        url = f"/static/{relative}"
        with db.connection(settings.db_path) as conn:
            conn.execute(
                "UPDATE medications SET ring_color = ?, chime_id = ?, strip_path = ?, strip_url = ? WHERE id = ?",
                (ring_color.upper(), chime_id, relative, url, medication_id),
            )
        return StripBindResponse(
            medication_id=medication_id, strip_url=url, ring_color=ring_color.upper(), chime_id=chime_id
        ).model_dump()

    @app.post("/api/voice/clone", response_model=VoiceCloneResponse)
    async def voice_clone(
        prescription_id: str = Form(...),
        language: str = Form("en"),
        use_sample: bool = Form(False),
        sample: UploadFile | None = File(default=None),
    ) -> dict[str, Any]:
        prescription = db.get_prescription(settings.db_path, prescription_id)
        if prescription is None:
            raise _error(404, "not_found", "Prescription not found.")
        if prescription["status"] == "archived":
            raise _error(409, "archived_plan", "This plan is archived. Parse or seed a plan first.")
        if language not in LANGUAGES:
            raise _error(422, "bad_language", "language must be one of ta, hi, en.")
        sample_bytes: bytes | None = None
        sample_mime: str | None = None
        if sample is not None and not use_sample:
            sample_bytes = await sample.read()
            if len(sample_bytes) > MAX_AUDIO_BYTES:
                raise _error(413, "audio_too_large", "Voice sample must be 25 MB or smaller.")
            if not sample_bytes:
                sample_bytes = None
            sample_mime = sample.content_type or "audio/webm"
        try:
            result = await voice_service.clone_and_synthesize(
                prescription_id,
                language,
                sample_bytes=sample_bytes,
                sample_mime=sample_mime,
                use_sample=use_sample,
            )
        except VoiceError as exc:
            raise _error(exc.status_code, exc.code, str(exc)) from exc
        return VoiceCloneResponse(**result).model_dump()

    @app.post("/api/plan/activate", response_model=PlanResponse)
    async def activate_plan(payload: ActivateRequest) -> dict[str, Any]:
        prescription = db.get_prescription(settings.db_path, payload.prescription_id)
        if prescription is None:
            raise _error(404, "not_found", "Prescription not found.")
        if prescription["status"] == "published":
            return _plan_response(settings, prescription["id"])
        if prescription["status"] != "draft":
            raise _error(409, "archived_plan", "Archived plans cannot be activated.")
        meds = db.get_medications(settings.db_path, prescription["id"])
        if not meds:
            raise _error(409, "empty_plan", "Add at least one medicine before launching.")

        missing_strips = [
            m["id"]
            for m in meds
            if not m.get("strip_path")
            or not (settings.static_dir / m["strip_path"]).is_file()
        ]
        if missing_strips:
            raise _error(
                409,
                "strip_not_bound",
                "Every medicine needs a bound strip photo before launching.",
                medication_ids=missing_strips,
            )
        unresolved = [
            m["id"]
            for m in meds
            if m.get("needs_review")
            or (float(m["morning"]) + float(m["noon"]) + float(m["night"])) <= 0
        ]
        if unresolved:
            raise _error(
                409,
                "unresolved_medications",
                "Resolve highlighted schedules before launching.",
                medication_ids=unresolved,
            )

        try:
            await voice_service.ensure_audio(prescription["id"])
        except VoiceError as exc:
            raise _error(exc.status_code, exc.code, str(exc)) from exc

        now = db.utcnow()
        with db.connection(settings.db_path) as conn:
            conn.execute(
                "UPDATE prescriptions SET status = 'archived' WHERE status = 'published' AND id != ?",
                (prescription["id"],),
            )
            conn.execute(
                "UPDATE prescriptions SET status = 'published', published_at = ? WHERE id = ? AND status = 'draft'",
                (now, prescription["id"]),
            )
        return _plan_response(settings, prescription["id"])

    @app.post("/api/handoff/create", response_model=HandoffCreateResponse)
    async def create_handoff(payload: HandoffCreateRequest) -> dict[str, Any]:
        prescription = db.get_prescription(settings.db_path, payload.prescription_id)
        if prescription is None:
            raise _error(404, "not_found", "Prescription not found.")
        if prescription["status"] != "published":
            raise _error(
                409,
                "not_published",
                "Publish the care plan before creating a phone hand-off.",
            )
        if not prescription.get("audio_key") or not prescription.get("audio_urls_json"):
            raise _error(409, "audio_not_ready", "Voice audio must be ready before hand-off.")

        token = secrets.token_urlsafe(24)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        now = datetime.now(timezone.utc)
        expires = now + timedelta(hours=HANDOFF_TTL_HOURS)
        now_iso = now.isoformat(timespec="seconds")
        expires_iso = expires.isoformat(timespec="seconds")
        with db.connection(settings.db_path) as conn:
            conn.execute("DELETE FROM handoff_tokens WHERE expires_at <= ?", (now_iso,))
            conn.execute(
                """
                INSERT INTO handoff_tokens (token_hash, prescription_id, created_at, expires_at)
                VALUES (?, ?, ?, ?)
                """,
                (token_hash, prescription["id"], now_iso, expires_iso),
            )
        return HandoffCreateResponse(
            token=token,
            expires_at=expires_iso,
            expires_in_seconds=HANDOFF_TTL_HOURS * 3600,
        ).model_dump()

    @app.get("/api/plan/current", response_model=PlanResponse)
    async def plan_current(handoff: str | None = None) -> dict[str, Any]:
        if handoff is not None:
            token_hash = hashlib.sha256(handoff.encode("utf-8")).hexdigest()
            with db.connection(settings.db_path) as conn:
                row = conn.execute(
                    "SELECT * FROM handoff_tokens WHERE token_hash = ?", (token_hash,)
                ).fetchone()
            if row is None:
                raise _error(
                    401,
                    "invalid_handoff",
                    "This hand-off link is invalid. Ask your caregiver for a new QR code.",
                )
            if row["revoked_at"]:
                raise _error(
                    410,
                    "handoff_revoked",
                    "This hand-off link was revoked. Ask your caregiver for a new QR code.",
                )
            try:
                expires_at = datetime.fromisoformat(row["expires_at"])
            except (TypeError, ValueError) as exc:
                raise _error(
                    410,
                    "handoff_expired",
                    "This hand-off link is no longer valid. Ask your caregiver for a new QR code.",
                ) from exc
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=timezone.utc)
            if expires_at <= datetime.now(timezone.utc):
                raise _error(
                    410,
                    "handoff_expired",
                    "This hand-off link has expired. Ask your caregiver for a new QR code.",
                )
            prescription = db.get_prescription(settings.db_path, row["prescription_id"])
            if prescription is None:
                raise _error(
                    410,
                    "handoff_plan_missing",
                    "This care plan is no longer available. Ask your caregiver for a new QR code.",
                )
            if prescription["status"] != "published":
                raise _error(
                    410,
                    "handoff_plan_archived",
                    "This care plan was replaced. Ask your caregiver for a new QR code.",
                )
            return _plan_response(settings, prescription["id"])

        prescription = db.get_published(settings.db_path)
        if prescription is None:
            raise _error(404, "no_published_plan", "No published plan yet. Run Quick Launch or finish setup.")
        return _plan_response(settings, prescription["id"])

    @app.post("/api/demo/seed-or-reset", response_model=PlanResponse)
    async def demo_seed_or_reset() -> dict[str, Any]:
        return await seed_demo()

    @app.post("/api/verify/strip", response_model=VerifyStripResponse)
    async def verify_strip(
        frame: UploadFile = File(...),
        expected_medication_id: str = Form(...),
    ) -> dict[str, Any]:
        data = await frame.read()
        if len(data) > MAX_IMAGE_BYTES:
            raise _error(413, "image_too_large", "Frame must be 12 MB or smaller.")
        try:
            result, _provider = await verifier.verify(data, expected_medication_id)
        except StripVerificationError as exc:
            raise _error(exc.status_code, exc.code, str(exc)) from exc
        return VerifyStripResponse(**result).model_dump()

    return app


app = create_app()
