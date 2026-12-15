"""Stage 1 — Gemini Vision converts a handwritten Rx photo into rx-extract/v1.

Gemini is the *extractor only*: it transcribes and tokenizes shorthand into raw
fields. Canonical schedule fields are forbidden by the schema so the analyzer
stage (Adaption or RuleAnalyzer) is the single source of schedule semantics.
"""
from __future__ import annotations

import base64
import io
import json
import re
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
      "name": "medicine name with strength as written, e.g. Telma 40",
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
- Do not invent medicines that are not legible in the image. If a line is not a medication, skip it.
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
        self._client = client

    async def _post(self, url: str, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            if self._client is not None:
                response = await self._client.post(url, json=payload, timeout=self.settings.gemini_timeout_s)
            else:
                async with httpx.AsyncClient(timeout=self.settings.gemini_timeout_s) as client:
                    response = await client.post(url, json=payload)
        except httpx.HTTPError as exc:
            raise ExtractionError(f"gemini_network_error: {type(exc).__name__}") from exc
        if response.status_code >= 400:
            raise ExtractionError(f"gemini_http_{response.status_code}")
        try:
            return response.json()
        except ValueError as exc:
            raise ExtractionError("gemini_invalid_json_response") from exc

    async def extract(self, image_bytes: bytes, mime_type: str | None = None) -> RxExtraction:
        if not self.settings.gemini_api_key:
            raise ExtractionError("gemini_not_configured")
        image_b64, jpeg_mime = prepare_image_for_ai(image_bytes, mime_type, max_side=1600, quality=85)
        url = f"{self.settings.gemini_endpoint.rstrip('/')}/models/{self.model}:generateContent?key={self.settings.gemini_api_key}"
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
                "maxOutputTokens": 2048,
            },
        }
        data = await self._post(url, payload)
        try:
            candidates = data.get("candidates") or []
            parts = candidates[0]["content"]["parts"]
            text = "".join(part.get("text", "") for part in parts if isinstance(part, dict))
            parsed = _json_from_text(text)
            if isinstance(parsed, list):
                parsed = {"lines": parsed}
            if not isinstance(parsed, dict):
                raise ValueError("extraction root must be an object")
            parsed.setdefault("schema_version", "rx-extract/v1")
            return RxExtraction.model_validate(parsed)
        except (KeyError, IndexError, TypeError, ValueError, ValidationError) as exc:
            raise ExtractionError(f"gemini_extraction_contract_error: {type(exc).__name__}") from exc
