"""Stage 2 — Adaption analyzer adapter.

Receives the structured extraction data (rx-extract/v1) from Gemini and returns
rx-analysis/v1. The HTTP envelope is isolated in `_build_payload` and
`_unwrap_response` so a live Adaption deployment only requires env values
(and, if its endpoint differs, one small adapter change).
"""
from __future__ import annotations

import json
import re
from typing import Any

import httpx
from pydantic import ValidationError

from config import Settings
from schemas import AnalyzedMedication, RxAnalysis, RxExtraction


class AnalyzerError(RuntimeError):
    """Adaption call failed or returned data outside rx-analysis/v1."""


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


class AdaptionAnalyzer:
    provider = "adaption"

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self.model_id = settings.adaption_model_id or ""
        self.version = f"adaption:{self.model_id}" if self.model_id else "adaption"
        self._client = client

    def _build_payload(self, extraction: RxExtraction, prescription_id: str | None) -> dict[str, Any]:
        data = extraction.model_dump(mode="json")
        payload: dict[str, Any] = {
            "model": self.model_id,
            "task": "indian_rx_shorthand_analysis",
            "output_schema": "rx-analysis/v1",
            "input": {"prescription_id": prescription_id, **data},
        }
        # Dataset that improved the fine-tuned Adaption shorthand analyzer.
        if self.settings.adaption_dataset_id:
            payload["dataset_id"] = self.settings.adaption_dataset_id
        return payload

    @staticmethod
    def _unwrap_response(body: Any) -> dict[str, Any]:
        value: Any = body
        for key in ("output", "result", "data", "analysis", "response"):
            if isinstance(value, dict) and key in value and not (
                key == "data" and isinstance(value.get("medications"), list)
            ):
                value = value[key]
                break
        if isinstance(value, str):
            value = _json_from_text(value)
        if isinstance(value, list):
            value = {"medications": value}
        if not isinstance(value, dict):
            raise AnalyzerError("adaption_response_not_object")
        if "medications" not in value and isinstance(value.get("medications"), list) is False:
            # Some envelopes wrap the analysis one level deeper.
            for key in ("output", "result", "analysis"):
                nested = value.get(key)
                if isinstance(nested, str):
                    nested = _json_from_text(nested)
                if isinstance(nested, dict) and isinstance(nested.get("medications"), list):
                    value = nested
                    break
        if "medications" not in value:
            raise AnalyzerError("adaption_missing_medications")
        value = dict(value)
        value.setdefault("schema_version", "rx-analysis/v1")
        return value

    async def analyze(self, extraction: RxExtraction, prescription_id: str | None = None) -> RxAnalysis:
        if not (self.settings.adaption_model_id and self.settings.adaption_api_key):
            raise AnalyzerError("adaption_not_configured")
        url = f"{self.settings.adaption_api_base_url.rstrip('/')}/models/{self.model_id}/infer"
        headers = {
            "Authorization": f"Bearer {self.settings.adaption_api_key}",
            "Content-Type": "application/json",
        }
        payload = self._build_payload(extraction, prescription_id)
        try:
            if self._client is not None:
                response = await self._client.post(
                    url, json=payload, headers=headers, timeout=self.settings.adaption_timeout_s
                )
            else:
                async with httpx.AsyncClient(timeout=self.settings.adaption_timeout_s) as client:
                    response = await client.post(url, json=payload, headers=headers)
        except httpx.HTTPError as exc:
            raise AnalyzerError(f"adaption_network_error: {type(exc).__name__}") from exc

        if response.status_code >= 400:
            raise AnalyzerError(f"adaption_http_{response.status_code}")
        try:
            body = response.json()
            unwrapped = self._unwrap_response(body)
            analysis = RxAnalysis.model_validate(unwrapped)
        except AnalyzerError:
            raise
        except (ValueError, TypeError, ValidationError) as exc:
            raise AnalyzerError(f"adaption_contract_error: {type(exc).__name__}") from exc

        # Normalize defensively: drop meds whose line_id is not in the extraction.
        known_ids = {line.line_id for line in extraction.lines}
        valid: list[AnalyzedMedication] = []
        seen: set[str] = set()
        for med in analysis.medications:
            if med.line_id in known_ids and med.line_id not in seen:
                valid.append(med)
                seen.add(med.line_id)
        return RxAnalysis(
            schema_version="rx-analysis/v1",
            medications=valid,
            unresolved=list(analysis.unresolved),
        )
