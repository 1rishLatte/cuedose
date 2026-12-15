"""Stage 1 — Gemini Vision converts a handwritten Rx photo into rx-extract/v1.

Gemini is the *extractor only*: it transcribes and tokenizes shorthand into raw
fields. Canonical schedule fields are forbidden by the schema so the analyzer
stage (Adaption or RuleAnalyzer) is the single source of schedule semantics.
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import re
import time
from typing import Any

import httpx
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import ValidationError

from config import Settings
from schemas import ExtractedLine, RxExtraction

EXTRACTION_PROMPT = """You are a prescription transcription engine for Indian handwritten prescriptions.
Read the image and return ONLY a JSON object with this exact shape:
{
  "schema_version": "rx-extract/v1",
  "lines": [
    {
      "line_id": "L1",
      "raw_text": "exact transcription of the medication line",
      "name": "medicine name and strength exactly as written in the image",
      "strength": "e.g. 40 mg or null",
      "form": "tablet | capsule | syrup | injection | other or null",
      "frequency_raw": "frequency shorthand EXACTLY as written (OD, BD, TDS, HS, 1-0-1, 1/2-0-1/2, 0-0-1/2, etc.)",
      "meal_timing_raw": "meal shorthand exactly as written (AC, PC, AF, BF, WF) or null",
      "duration_raw": "duration as written or null",
      "confidence": 0.0
    }
  ]
}
CRITICAL RULES:
- Copy frequency and meal shorthand EXACTLY as written. Do NOT expand or convert shorthand.
- NEVER output morning, noon, night, schedule, or dose_per_intake fields. Another clinical analyzer does that.
- Only list medications that are CLEARLY LEGIBLE in the supplied image. Never use example drugs, prior knowledge, or guesses.
- If the image is blank, blurry, unreadable, not a medical prescription, or has no clearly legible medication lines, return exactly:
  {"schema_version": "rx-extract/v1", "lines": []}
- If a line is not a medication, skip it.
- confidence is your transcription confidence from 0 to 1 for that line.
- Output valid JSON only, with no markdown or commentary.
"""

SAMPLE_LINES: list[dict[str, Any]] = [
    {
        "line_id": "L1",
        "raw_text": "Tab Telma 40 OD AC",
        "name": "Telma 40",
        "strength": "40 mg",
        "form": "tablet",
        "frequency_raw": "OD",
        "meal_timing_raw": "AC",
        "duration_raw": "30 days",
        "confidence": 0.96,
    },
    {
        "line_id": "L2",
        "raw_text": "Tab Dolo 650 0-1-0 PC",
        "name": "Dolo 650",
        "strength": "650 mg",
        "form": "tablet",
        "frequency_raw": "0-1-0",
        "meal_timing_raw": "PC",
        "duration_raw": "5 days",
        "confidence": 0.95,
    },
    {
        "line_id": "L3",
        "raw_text": "Tab Glycomet GP 1 0-0-1/2 WF",
        "name": "Glycomet GP 1",
        "strength": "500 mg + 1 mg",
        "form": "tablet",
        "frequency_raw": "0-0-1/2",
        "meal_timing_raw": "WF",
        "duration_raw": "30 days",
        "confidence": 0.94,
    },
]


class ExtractionError(RuntimeError):
    """Gemini extraction failed or returned data outside rx-extract/v1."""


def sample_extraction() -> RxExtraction:
    return RxExtraction(
        schema_version="rx-extract/v1",
        lines=[ExtractedLine.model_validate(line) for line in SAMPLE_LINES],
    )


def _strip_code_fence(text: str) -> str:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def _json_from_text(text: str) -> Any:
    cleaned = _strip_code_fence(text)
    try:
        return json.loads(cleaned)
    except ValueError:
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start >= 0 and end > start:
            return json.loads(cleaned[start : end + 1])
        raise


def prepare_image_for_ai(
    data: bytes, mime_type: str | None, *, max_side: int = 1600, quality: int = 85
) -> tuple[str, str]:
    """Return (base64, mime_type) for a downscaled JPEG; raises ExtractionError on bad images."""
    if not data:
        raise ExtractionError("empty image")
    try:
        image = Image.open(io.BytesIO(data))
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((max_side, max_side))
        buffer = io.BytesIO()
        image.save(buffer, format="JPEG", quality=quality, optimize=True)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ExtractionError(f"invalid image: {exc}") from exc
    return base64.b64encode(buffer.getvalue()).decode("ascii"), "image/jpeg"


class FixtureExtractor:
    """Keyless extractor used for demos/tests. Input is the same rx-extract/v1."""

    provider = "sample_fixture"
    model = "fixture-rx-v1"

    def extract(self, image_bytes: bytes | None = None, mime_type: str | None = None) -> RxExtraction:
        return sample_extraction()


class GeminiExtractor:
    provider = "gemini"

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self.model = settings.gemini_model
        self.active_model = settings.gemini_model
        self._client = client

    def model_candidates(self) -> list[str]:
        ordered = [self.model, *self.settings.gemini_fallback_models]
        return list(dict.fromkeys(model for model in ordered if model))

    async def _post(
        self, url: str, payload: dict[str, Any], timeout_s: float | None = None
    ) -> dict[str, Any]:
        timeout = max(3.0, timeout_s if timeout_s is not None else self.settings.gemini_timeout_s)
        try:
            if self._client is not None:
                response = await self._client.post(url, json=payload, timeout=timeout)
            else:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    response = await client.post(url, json=payload)
        except httpx.HTTPError as exc:
            raise ExtractionError(f"gemini_network_error: {type(exc).__name__}") from exc
        if response.status_code >= 400:
            detail = ""
            try:
                error_body = response.json()
                message = (error_body.get("error") or {}).get("message", "") if isinstance(error_body, dict) else ""
                if message:
                    detail = f": {str(message)[:180]}"
            except Exception:
                pass
            raise ExtractionError(f"gemini_http_{response.status_code}{detail}")
        try:
            return response.json()
        except ValueError as exc:
            raise ExtractionError("gemini_invalid_json_response") from exc

    async def extract(self, image_bytes: bytes, mime_type: str | None = None) -> RxExtraction:
        if not self.settings.gemini_api_key:
            raise ExtractionError("gemini_not_configured")
        image_b64, jpeg_mime = prepare_image_for_ai(image_bytes, mime_type, max_side=1600, quality=85)
        payload = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"inline_data": {"mime_type": jpeg_mime, "data": image_b64}},
                        {"text": EXTRACTION_PROMPT},
                    ],
                }
            ],
            "generationConfig": {
                "temperature": 0,
                "responseMimeType": "application/json",
                "maxOutputTokens": 4096,
            },
        }

        last_error: ExtractionError | None = None
        deadline = time.monotonic() + max(10.0, self.settings.gemini_total_timeout_s)
        for model in self.model_candidates():
            if time.monotonic() >= deadline:
                break
            url = f"{self.settings.gemini_endpoint.rstrip('/')}/models/{model}:generateContent?key={self.settings.gemini_api_key}"
            data: dict[str, Any] | None = None
            for attempt in range(2):
                if time.monotonic() >= deadline:
                    break
                try:
                    remaining = deadline - time.monotonic()
                    data = await self._post(
                        url, payload, timeout_s=min(self.settings.gemini_timeout_s, remaining)
                    )
                    break
                except ExtractionError as exc:
                    last_error = exc
                    message = str(exc)
                    # Retry only quick overload/retirement responses. A network timeout
                    # should move straight to the next model instead of burning another
                    # full timeout on the same overloaded endpoint.
                    quick_retry = any(
                        tag in message
                        for tag in (
                            "gemini_http_429",
                            "gemini_http_500",
                            "gemini_http_502",
                            "gemini_http_503",
                            "gemini_http_504",
                            "gemini_http_404",
                        )
                    )
                    if quick_retry and attempt == 0:
                        await asyncio.sleep(0.5)
                        continue
                    break
            if data is None:
                # Overloaded / retired / timed-out model: try the next available model.
                continue

            try:
                candidates = data.get("candidates") or []
                parts = candidates[0]["content"]["parts"]
                # Gemini thinking models can return thought parts; only the final answer is JSON.
                text = "".join(
                    part.get("text", "")
                    for part in parts
                    if isinstance(part, dict)
                    and not part.get("thought")
                    and isinstance(part.get("text"), str)
                )
                if not text.strip():
                    raise ValueError("empty extraction text")
                parsed = _json_from_text(text)
                if isinstance(parsed, list):
                    parsed = {"lines": parsed}
                if not isinstance(parsed, dict):
                    raise ValueError("extraction root must be an object")
                # A valid "no legible medications" answer is final; do not retry other models.
                if isinstance(parsed.get("lines"), list) and len(parsed["lines"]) == 0:
                    raise ExtractionError("gemini_no_medications_found")
                parsed.setdefault("schema_version", "rx-extract/v1")
                extraction = RxExtraction.model_validate(parsed)
                self.active_model = model
                return extraction
            except ExtractionError:
                raise
            except (KeyError, IndexError, TypeError, ValueError, ValidationError) as exc:
                last_error = ExtractionError(f"gemini_extraction_contract_error: {type(exc).__name__}")
                continue

        raise last_error or ExtractionError("gemini_extraction_failed")
