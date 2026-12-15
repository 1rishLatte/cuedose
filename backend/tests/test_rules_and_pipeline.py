from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from config import BASE_DIR, Settings
from schemas import (
    AnalyzedMedication,
    DoseSchedule,
    ExtractedLine,
    RxAnalysis,
    RxExtraction,
)
from services.adaption_analyzer import AdaptionAnalyzer, AnalyzerError
from services.gemini_extractor import (
    ExtractionError,
    GeminiExtractor,
    sample_extraction,
)
from services.rule_analyzer import RuleAnalyzer, parse_meal_timing, parse_schedule
from services.rx_parser import RxPipeline
from services.voice_scripts import audio_key_for, build_scripts
from tests.conftest import seed_strip_bytes


# --------------------------------------------------------------------------- rules
@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("OD", (1, 0, 0)),
        ("BD", (1, 0, 1)),
        ("TDS", (1, 1, 1)),
        ("HS", (0, 0, 1)),
        ("1-0-1", (1, 0, 1)),
        ("1/2-0-1/2", (0.5, 0, 0.5)),
        ("½-0-½", (0.5, 0, 0.5)),
        ("0-0-1/2", (0, 0, 0.5)),
        ("1/2 HS", (0, 0, 0.5)),
        ("2 BD", (2, 0, 2)),
        ("O.D.", (1, 0, 0)),
    ],
)
def test_parse_schedule_variants(raw: str, expected: tuple[float, float, float]) -> None:
    values, flags, _ = parse_schedule(raw)
    assert values == pytest.approx(expected)
    assert flags == []


@pytest.mark.parametrize("raw", ["", None, "SOS", "PRN", "whenever required", "weird text"])
def test_parse_schedule_unresolved_is_never_guessed(raw: str | None) -> None:
    values, flags, _ = parse_schedule(raw)
    assert values == (0.0, 0.0, 0.0)
    assert flags


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("AC", "before_food"),
        ("PC", "after_food"),
        ("AF", "after_food"),
        ("BF", "before_food"),
        ("WF", "with_food"),
        ("with food", "with_food"),
        (None, "anytime"),
        ("something", "anytime"),
    ],
)
def test_parse_meal_timing(raw: str | None, expected: str) -> None:
    assert parse_meal_timing(raw)[0] == expected


def test_rule_analyzer_flags_unresolved_line() -> None:
    extraction = RxExtraction(
        lines=[
            ExtractedLine(
                line_id="L1",
                raw_text="Tab X SOS",
                name="X",
                frequency_raw="SOS",
                meal_timing_raw=None,
                confidence=0.9,
            ),
            ExtractedLine(
                line_id="L2",
                raw_text="Tab Y 1-0-1 PC",
                name="Y",
                frequency_raw="1-0-1",
                meal_timing_raw="PC",
                confidence=0.95,
            ),
        ]
    )
    analysis = RuleAnalyzer().analyze(extraction)
    first, second = analysis.medications
    assert first.needs_review is True
    assert first.schedule.morning + first.schedule.noon + first.schedule.night == 0
    assert "as_needed_requires_review" in first.flags
    assert analysis.unresolved and analysis.unresolved[0]["line_id"] == "L1"
    assert second.needs_review is False
    assert second.schedule.as_dict() == {"morning": 1, "noon": 0, "night": 1}
    assert second.meal_timing == "after_food"


# ----------------------------------------------------------------------- contracts
def test_extraction_contract_forbids_canonical_schedule_fields() -> None:
    raw = sample_extraction().model_dump(mode="json")
    raw["lines"][0]["morning"] = 1  # Gemini must never emit this
    with pytest.raises(ValidationError):
        RxExtraction.model_validate(raw)


# ------------------------------------------------------------------ fakes / order
class FakeGemini:
    provider = "gemini"
    model = "fake-gemini"

    def __init__(self, fail: bool = False) -> None:
        self.fail = fail
        self.calls = 0

    async def extract(self, image_bytes: bytes, mime_type: str | None = None) -> RxExtraction:
        self.calls += 1
        if self.fail:
            raise ExtractionError("boom")
        return sample_extraction()


class FakeAdaption:
    provider = "adaption"
    version = "adaption:fake-model"

    def __init__(self, mode: str = "ok") -> None:
        self.mode = mode
        self.inputs: list[dict[str, Any]] = []

    async def analyze(self, extraction: RxExtraction, prescription_id: str | None = None) -> RxAnalysis:
        self.inputs.append(extraction.model_dump(mode="json"))
        if self.mode == "error":
            raise AnalyzerError("adaption_network_error: boom")
        full = RuleAnalyzer().analyze(extraction, prescription_id)
        if self.mode == "partial":
            return RxAnalysis(
                schema_version="rx-analysis/v1",
                medications=[full.medications[0]],
                unresolved=[],
            )
        # Simulate Adaption's own schedule semantics (2-0-0) to prove it is authoritative.
        first = full.medications[0]
        overridden = AnalyzedMedication(
            line_id=first.line_id,
            name=first.name,
            dose_per_intake=2,
            schedule=DoseSchedule(morning=2, noon=0, night=0),
            meal_timing="before_food",
            confidence=0.99,
            needs_review=False,
            normalization={"frequency_raw": extraction.lines[0].frequency_raw, "rule": "adaption"},
        )
        return RxAnalysis(medications=[overridden, *full.medications[1:]])


def _pipeline(settings: Settings, extractor, analyzer) -> RxPipeline:
    return RxPipeline(settings, extractor=extractor, analyzer=analyzer)


def test_pipeline_calls_gemini_then_adaption_with_structured_data(settings: Settings) -> None:
    gemini, adaption = FakeGemini(), FakeAdaption("ok")
    outcome = asyncio.run(_pipeline(settings, gemini, adaption).parse(b"img", "image/png", "rx_test"))

    assert gemini.calls == 1
    assert len(adaption.inputs) == 1
    assert adaption.inputs[0]["schema_version"] == "rx-extract/v1"
    assert adaption.inputs[0]["lines"][0]["frequency_raw"] == "OD"
    serialized = json.dumps(adaption.inputs[0])
    for forbidden in ('"morning"', '"noon"', '"night"', '"schedule"', '"dose_per_intake"'):
        assert forbidden not in serialized

    assert outcome.meta.extractor == "gemini"
    assert outcome.meta.analyzer == "adaption"
    assert outcome.meta.analyzer_version == "adaption:fake-model"
    assert outcome.meta.used_fallback is False
    # Adaption is authoritative for schedule semantics.
    assert outcome.medications[0]["schedule"] == {"morning": 2.0, "noon": 0.0, "night": 0.0}
    assert outcome.medications[0]["dose_per_intake"] == 2.0


def test_pipeline_adaption_failure_falls_back_to_rules_with_metadata(settings: Settings) -> None:
    outcome = asyncio.run(
        _pipeline(settings, FakeGemini(), FakeAdaption("error")).parse(b"img", "image/png", "rx_test")
    )
    assert outcome.meta.extractor == "gemini"
    assert outcome.meta.analyzer == "rules"
    assert outcome.meta.used_fallback is True
    assert "adaption_fallback" in (outcome.meta.fallback_reason or "")
    assert outcome.medications[0]["schedule"] == {"morning": 1.0, "noon": 0.0, "night": 0.0}


def test_pipeline_partial_adaption_is_patched_per_line_and_flagged(settings: Settings) -> None:
    outcome = asyncio.run(
        _pipeline(settings, FakeGemini(), FakeAdaption("partial")).parse(b"img", "image/png", "rx_test")
    )
    assert outcome.meta.analyzer == "adaption"
    assert outcome.meta.used_fallback is True
    assert "adaption_incomplete_lines: L2,L3" in (outcome.meta.fallback_reason or "")
    by_name = {m["name"]: m for m in outcome.medications}
    assert by_name["Telma 40"]["needs_review"] is False
    assert by_name["Dolo 650"]["needs_review"] is True
    assert by_name["Glycomet GP 1"]["needs_review"] is True


def test_pipeline_gemini_failure_raises_instead_of_substituting_sample_medicines(
    settings: Settings,
) -> None:
    """A real photo must never silently return the 3 demo medicines when Gemini fails."""
    with pytest.raises(ExtractionError):
        asyncio.run(
            _pipeline(settings, FakeGemini(fail=True), None).parse(b"img", "image/png", "rx_test")
        )


# -------------------------------------------------------------- HTTP provider paths
def _gemini_response(lines: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "candidates": [
            {
                "content": {
                    "parts": [
                        # Gemini thinking models may emit a thought part before the JSON answer.
                        {"text": "Let me inspect the handwriting carefully before transcribing.", "thought": True},
                        {"text": json.dumps({"schema_version": "rx-extract/v1", "lines": lines})},
                    ]
                }
            }
        ]
    }


def test_gemini_extractor_http_payload_and_contract(settings: Settings) -> None:
    settings = Settings(
        static_dir=settings.static_dir,
        seed_assets_dir=settings.seed_assets_dir,
        db_path=settings.db_path,
        gemini_api_key="test-key",
    )
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json=_gemini_response(sample_extraction().model_dump(mode="json")["lines"]))

    transport = httpx.MockTransport(handler)
    async def run():
        async with httpx.AsyncClient(transport=transport) as client:
            extractor = GeminiExtractor(settings, client=client)
            return await extractor.extract(seed_strip_bytes(), "image/png")

    extraction = asyncio.run(run())
    assert extraction.lines[0].frequency_raw == "OD"
    assert extraction.lines[2].frequency_raw == "0-0-1/2"
    request = captured[0]
    assert "models/gemini-3.1-flash-lite:generateContent" in str(request.url)
    assert "key=test-key" in str(request.url)
    body = json.loads(request.content)
    prompt = body["contents"][0]["parts"][1]["text"]
    assert "NEVER output morning, noon, night" in prompt
    assert body["contents"][0]["parts"][0]["inline_data"]["mime_type"] == "image/jpeg"

    # If a model ignores the contract and emits canonical schedule fields, reject it.
    bad_lines = sample_extraction().model_dump(mode="json")["lines"]
    bad_lines[0]["morning"] = 1
    transport_bad = httpx.MockTransport(lambda request: httpx.Response(200, json=_gemini_response(bad_lines)))
    async def run_bad():
        async with httpx.AsyncClient(transport=transport_bad) as client:
            await GeminiExtractor(settings, client=client).extract(seed_strip_bytes(), "image/png")
    with pytest.raises(ExtractionError):
        asyncio.run(run_bad())


def test_gemini_extractor_blank_image_returns_no_medications_without_model_retries(settings: Settings) -> None:
    settings = Settings(
        static_dir=settings.static_dir,
        seed_assets_dir=settings.seed_assets_dir,
        db_path=settings.db_path,
        gemini_api_key="test-key",
        gemini_fallback_models=("fallback-a", "fallback-b"),
    )
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(200, json=_gemini_response([]))

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            await GeminiExtractor(settings, client=client).extract(seed_strip_bytes(), "image/png")

    with pytest.raises(ExtractionError) as excinfo:
        asyncio.run(run())
    assert "gemini_no_medications_found" in str(excinfo.value)
    assert len(calls) == 1  # do not waste calls on other models after a valid empty result
    # Prompt must not anchor the model with specific medicine names.
    from services.gemini_extractor import EXTRACTION_PROMPT

    for drug_example in ("Telma 40", "Dolo 650", "Glycomet GP 1"):
        assert drug_example not in EXTRACTION_PROMPT


def test_gemini_extractor_falls_back_when_primary_model_is_overloaded(settings: Settings) -> None:
    settings = Settings(
        static_dir=settings.static_dir,
        seed_assets_dir=settings.seed_assets_dir,
        db_path=settings.db_path,
        gemini_api_key="test-key",
        gemini_model="primary-model",
        gemini_fallback_models=("fallback-model",),
    )
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        if "primary-model" in str(request.url):
            return httpx.Response(503, json={"error": {"code": 503, "message": "This model is currently experiencing high demand."}})
        return httpx.Response(200, json=_gemini_response(sample_extraction().model_dump(mode="json")["lines"]))

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            extractor = GeminiExtractor(settings, client=client)
            extraction = await extractor.extract(seed_strip_bytes(), "image/png")
            return extractor, extraction

    extractor, extraction = asyncio.run(run())
    assert extractor.active_model == "fallback-model"
    assert any("primary-model" in url for url in calls)
    assert any("fallback-model" in url for url in calls)
    assert extraction.lines[0].name == "Telma 40"


def test_adaption_analyzer_http_payload_and_unwrap(settings: Settings) -> None:
    settings = Settings(
        static_dir=settings.static_dir,
        seed_assets_dir=settings.seed_assets_dir,
        db_path=settings.db_path,
        adaption_model_id="rx-shorthand-v3",
        adaption_api_key="adaption-secret",
        adaption_dataset_id="82931fad-3c62-4483-98c8-127549e5f09f",
    )
    extraction = sample_extraction()
    analysis = RuleAnalyzer().analyze(extraction)
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"output": json.dumps(analysis.model_dump(mode="json"))})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await AdaptionAnalyzer(settings, client=client).analyze(extraction, "rx_1")

    result = asyncio.run(run())
    assert len(result.medications) == 3
    request = captured[0]
    assert str(request.url) == "https://api.adaption.ai/v1/models/rx-shorthand-v3/infer"
    assert request.headers["authorization"] == "Bearer adaption-secret"
    body = json.loads(request.content)
    assert body["input"]["schema_version"] == "rx-extract/v1"
    assert body["input"]["lines"][1]["frequency_raw"] == "0-1-0"
    assert body["dataset_id"] == "82931fad-3c62-4483-98c8-127549e5f09f"
    assert "morning" not in json.dumps(body["input"])

    async def run_bad():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"weird": "payload"}))
        ) as client:
            await AdaptionAnalyzer(settings, client=client).analyze(extraction, "rx_1")

    with pytest.raises(AnalyzerError):
        asyncio.run(run_bad())


# ------------------------------------------------------------------ voice scripts
def test_voice_scripts_localized_and_content_addressed() -> None:
    meds = [
        {
            "name": "Telma 40",
            "morning": 1,
            "noon": 0,
            "night": 0,
            "meal_timing": "before_food",
        },
        {
            "name": "Dolo 650",
            "morning": 0,
            "noon": 1,
            "night": 0,
            "meal_timing": "after_food",
        },
        {
            "name": "Glycomet GP 1",
            "morning": 0,
            "noon": 0,
            "night": 0.5,
            "meal_timing": "with_food",
        },
    ]
    en = build_scripts(meds, "en")
    hi = build_scripts(meds, "hi")
    ta = build_scripts(meds, "ta")
    assert "Telma 40" in en["morning"] and "before food" in en["morning"]
    assert "Dolo 650" in en["noon"] and "Glycomet" not in en["noon"]
    assert "half a tablet" in en["night"] and "Glycomet GP 1" in en["night"]
    assert "सुबह" in hi["morning"] and "காலை" in ta["morning"]
    assert set(en) == {"morning", "noon", "night", "match_confirm", "mismatch_warn"}

    key_a = audio_key_for(en, "en", "voice-1", "eleven_multilingual_v2")
    assert key_a == audio_key_for(build_scripts(meds, "en"), "en", "voice-1", "eleven_multilingual_v2")
    assert key_a != audio_key_for(hi, "hi", "voice-1", "eleven_multilingual_v2")
    assert key_a != audio_key_for(en, "en", "voice-2", "eleven_multilingual_v2")
    changed = [dict(m) for m in meds]
    changed[1]["noon"] = 0
    changed[1]["night"] = 1
    assert key_a != audio_key_for(build_scripts(changed, "en"), "en", "voice-1", "eleven_multilingual_v2")
