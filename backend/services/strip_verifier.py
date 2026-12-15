"""Closed-loop strip verifier.

Gemini 2.5 Flash multimodal compares the live camera frame with the bound
reference strip. Without a key (or on API failure) a local Pillow perceptual
similarity check performs best-effort verification and is labelled as fallback
in the server log. API response stays strictly {match, detected_medication_id,
expected_medication_id}.
"""
from __future__ import annotations

import base64
import io
import json
import math
from pathlib import Path
from typing import Any

import httpx
from PIL import Image, ImageOps, UnidentifiedImageError

import db
from config import Settings
from services.gemini_extractor import _json_from_text, prepare_image_for_ai

VERIFY_PROMPT = """You are verifying a medicine strip for a patient who cannot read.
Image 1 is the REFERENCE blister strip for the expected medicine (expected_medication_id = "{expected_id}").
Image 2 is the LIVE CAMERA FRAME captured by the patient's phone.
Decide whether the live frame shows the SAME physical medicine strip/packaging as the reference:
same product name/strength (if visible), same tablet/capsule colors and arrangement, same pack design.
Do not require identical lighting, angle, or crop.
Return ONLY JSON: {{"match": true_or_false, "detected_medication_id": "{expected_id}" if match else null, "confidence": 0.0}}
"""


class StripVerificationError(RuntimeError):
    def __init__(self, message: str, *, status_code: int = 400, code: str = "strip_error") -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code


# ---------------------------------------------------------------------------
# Local perceptual fallback (Pillow). Calibrated for flat demo strips.
# ---------------------------------------------------------------------------
LOCAL_MATCH_THRESHOLD = 0.86


def _rgb_histogram(image: Image.Image) -> list[float]:
    small = image.convert("RGB").resize((64, 64), Image.Resampling.BILINEAR)
    bins = 6
    counts = [0] * (bins**3)
    pixels = list(small.getdata())
    for r, g, b in pixels:
        idx = (r * bins // 256) * bins * bins + (g * bins // 256) * bins + (b * bins // 256)
        counts[idx] += 1
    total = float(len(pixels)) or 1.0
    vector = [c / total for c in counts]
    norm = math.sqrt(sum(v * v for v in vector)) or 1.0
    return [v / norm for v in vector]


def _gray_vector(image: Image.Image) -> list[float]:
    gray = image.convert("L").resize((16, 16), Image.Resampling.BILINEAR)
    values = [float(v) for v in gray.getdata()]
    mean = sum(values) / len(values)
    centered = [v - mean for v in values]
    norm = math.sqrt(sum(v * v for v in centered)) or 1.0
    return [v / norm for v in centered]


def _dhash_bits(image: Image.Image) -> list[int]:
    gray = image.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    pixels = list(gray.getdata())
    bits: list[int] = []
    for row in range(8):
        for col in range(8):
            bits.append(1 if pixels[row * 9 + col] > pixels[row * 9 + col + 1] else 0)
    return bits


def _load_image(data: bytes) -> Image.Image:
    try:
        image = Image.open(io.BytesIO(data))
        return ImageOps.exif_transpose(image).convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise StripVerificationError("invalid image frame", status_code=400) from exc


def local_similarity(image_a: Image.Image, image_b: Image.Image) -> float:
    hist_a, hist_b = _rgb_histogram(image_a), _rgb_histogram(image_b)
    hist_cos = max(0.0, min(1.0, sum(a * b for a, b in zip(hist_a, hist_b))))
    gray_a, gray_b = _gray_vector(image_a), _gray_vector(image_b)
    corr = sum(a * b for a, b in zip(gray_a, gray_b))  # already normalized correlation
    corr01 = max(0.0, min(1.0, (corr + 1.0) / 2.0))
    bits_a, bits_b = _dhash_bits(image_a), _dhash_bits(image_b)
    hamming_sim = 1.0 - sum(a != b for a, b in zip(bits_a, bits_b)) / len(bits_a)
    return 0.55 * hist_cos + 0.20 * corr01 + 0.25 * hamming_sim


class StripVerifier:
    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self._client = client

    async def _gemini_verify(
        self, frame_bytes: bytes, ref_bytes: bytes, expected_id: str
    ) -> dict[str, Any] | None:
        if not self.settings.gemini_api_key:
            return None
        try:
            frame_b64, frame_mime = prepare_image_for_ai(frame_bytes, None, max_side=768, quality=82)
            ref_b64, ref_mime = prepare_image_for_ai(ref_bytes, None, max_side=768, quality=82)
        except Exception:
            return None
        url = f"{self.settings.gemini_endpoint.rstrip('/')}/models/{self.settings.gemini_model}:generateContent?key={self.settings.gemini_api_key}"
        payload = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": "REFERENCE STRIP (expected medicine)"},
                        {"inline_data": {"mime_type": ref_mime, "data": ref_b64}},
                        {"text": "LIVE CAMERA FRAME"},
                        {"inline_data": {"mime_type": frame_mime, "data": frame_b64}},
                        {"text": VERIFY_PROMPT.format(expected_id=expected_id)},
                    ],
                }
            ],
            "generationConfig": {
                "temperature": 0,
                "responseMimeType": "application/json",
                "maxOutputTokens": 256,
            },
        }
        try:
            if self._client is not None:
                response = await self._client.post(
                    url, json=payload, timeout=self.settings.verify_timeout_s
                )
            else:
                async with httpx.AsyncClient(timeout=self.settings.verify_timeout_s) as client:
                    response = await client.post(url, json=payload)
            if response.status_code >= 400:
                return None
            data = response.json()
            parts = data["candidates"][0]["content"]["parts"]
            text = "".join(
                p.get("text", "")
                for p in parts
                if isinstance(p, dict) and not p.get("thought") and isinstance(p.get("text"), str)
            )
            parsed = _json_from_text(text)
            if not isinstance(parsed, dict) or not isinstance(parsed.get("match"), bool):
                return None
            match = bool(parsed["match"])
            detected = None
            if match:
                detected = expected_id
            else:
                candidate = parsed.get("detected_medication_id")
                if isinstance(candidate, str) and candidate and candidate != expected_id:
                    detected = candidate
            return {"match": match, "detected_medication_id": detected}
        except Exception:
            return None

    def _reference_path(self, strip_path: str | None) -> Path | None:
        if not strip_path:
            return None
        base = self.settings.static_dir.resolve()
        candidate = (base / strip_path).resolve()
        if base not in candidate.parents and candidate != base:
            return None
        return candidate if candidate.is_file() else None

    def _local_verify(
        self, frame_image: Image.Image, expected_id: str, expected_ref: Path
    ) -> tuple[dict[str, Any], str]:
        expected_score = local_similarity(frame_image, _load_image(expected_ref.read_bytes()))
        best_id: str | None = expected_id
        best_score = expected_score
        # Compare against every bound reference strip so a wrong strip can be named.
        with db.connection(self.settings.db_path) as conn:
            rows = conn.execute(
                "SELECT id, strip_path FROM medications WHERE strip_path IS NOT NULL"
            ).fetchall()
        for row in rows:
            if row["id"] == expected_id:
                continue
            path = self._reference_path(row["strip_path"])
            if path is None:
                continue
            score = local_similarity(frame_image, _load_image(path.read_bytes()))
            if score > best_score + 1e-9:
                best_score = score
                best_id = row["id"]
        match = best_id == expected_id and expected_score >= LOCAL_MATCH_THRESHOLD
        if match:
            return {"match": True, "detected_medication_id": expected_id}, "local_fallback"
        detected = best_id if (best_id != expected_id and best_score >= LOCAL_MATCH_THRESHOLD) else None
        return {"match": False, "detected_medication_id": detected}, "local_fallback"

    async def verify(
        self, frame_bytes: bytes, expected_medication_id: str
    ) -> tuple[dict[str, Any], str]:
        med = db.get_medication(self.settings.db_path, expected_medication_id)
        if med is None:
            raise StripVerificationError("medication not found", status_code=404, code="not_found")
        prescription = db.get_prescription(self.settings.db_path, med["prescription_id"])
        ref_path = self._reference_path(med.get("strip_path"))
        if ref_path is None:
            raise StripVerificationError(
                "no reference strip is bound to this medicine", status_code=409, code="strip_not_bound"
            )
        frame_image = _load_image(frame_bytes)
        ref_bytes = ref_path.read_bytes()

        provider = "local_fallback"
        result: dict[str, Any] | None = None
        if self.settings.gemini_configured:
            result = await self._gemini_verify(frame_bytes, ref_bytes, expected_medication_id)
            if result is not None:
                provider = "gemini"
        if result is None:
            result, provider = self._local_verify(frame_image, expected_medication_id, ref_path)

        response = {
            "match": bool(result["match"]),
            "detected_medication_id": result.get("detected_medication_id"),
            "expected_medication_id": expected_medication_id,
        }
        with db.connection(self.settings.db_path) as conn:
            conn.execute(
                """
                INSERT INTO verification_log (
                    prescription_id, expected_medication_id, detected_medication_id,
                    match, provider, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    prescription["id"] if prescription else None,
                    expected_medication_id,
                    response["detected_medication_id"],
                    1 if response["match"] else 0,
                    provider,
                    db.utcnow(),
                ),
            )
        return response, provider
