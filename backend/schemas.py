"""Versioned contracts for the CueDose Rx pipeline and API."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

MealTiming = Literal["before_food", "with_food", "after_food", "anytime"]
AudioKeyName = Literal["morning", "noon", "night", "match_confirm", "mismatch_warn"]


class DoseSchedule(BaseModel):
    morning: float = Field(ge=0, le=4)
    noon: float = Field(ge=0, le=4)
    night: float = Field(ge=0, le=4)

    def as_dict(self) -> dict[str, float]:
        return {"morning": self.morning, "noon": self.noon, "night": self.night}


# ---------------------------------------------------------------------------
# Stage 1 contract (Gemini -> Adaption). Deliberately forbids canonical fields.
# ---------------------------------------------------------------------------
class ExtractedLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    line_id: str
    raw_text: str
    name: str
    strength: str | None = None
    form: str | None = None
    frequency_raw: str
    meal_timing_raw: str | None = None
    duration_raw: str | None = None
    confidence: float = Field(default=0.8, ge=0, le=1)


class RxExtraction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["rx-extract/v1"] = "rx-extract/v1"
    lines: list[ExtractedLine] = Field(min_length=1)


# ---------------------------------------------------------------------------
# Stage 2 contract (Adaption or RuleAnalyzer -> backend finalizer)
# ---------------------------------------------------------------------------
class AnalyzedMedication(BaseModel):
    model_config = ConfigDict(extra="ignore")

    line_id: str
    name: str = ""
    dose_per_intake: float = Field(default=0, ge=0, le=4)
    schedule: DoseSchedule
    meal_timing: MealTiming = "anytime"
    confidence: float = Field(default=0.8, ge=0, le=1)
    needs_review: bool = False
    flags: list[str] = Field(default_factory=list)
    normalization: dict[str, Any] = Field(default_factory=dict)


class RxAnalysis(BaseModel):
    model_config = ConfigDict(extra="ignore")

    schema_version: Literal["rx-analysis/v1"] = "rx-analysis/v1"
    medications: list[AnalyzedMedication] = Field(default_factory=list)
    unresolved: list[Any] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# API output contracts
# ---------------------------------------------------------------------------
class AnalysisMeta(BaseModel):
    extractor: Literal["gemini", "sample_fixture"]
    extractor_model: str | None = None
    analyzer: Literal["adaption", "rules"]
    analyzer_version: str
    used_fallback: bool = False
    fallback_reason: str | None = None
    needs_review: bool = False
    voice_provider: Literal["elevenlabs", "local_cue"] | None = None


class RxMedicationOut(BaseModel):
    id: str
    name: str
    dose_per_intake: float
    schedule: DoseSchedule
    meal_timing: MealTiming
    safety_warning: str
    needs_review: bool = False


class RxParseResponse(BaseModel):
    prescription_id: str
    medications: list[RxMedicationOut]
    analysis: AnalysisMeta


class PlanMedicationOut(RxMedicationOut):
    ring_color: str = "#F3E7CC"
    chime_id: str = "soft-bell"
    strip_url: str | None = None


class AudioUrls(BaseModel):
    morning: str
    noon: str
    night: str
    match_confirm: str
    mismatch_warn: str


class PlanResponse(BaseModel):
    prescription_id: str
    language: Literal["ta", "hi", "en"] = "en"
    medications: list[PlanMedicationOut]
    audio_urls: AudioUrls
    voice_provider: Literal["elevenlabs", "local_cue"] = "local_cue"
    audio_key: str
    analysis: AnalysisMeta | None = None


class MedicationPatch(BaseModel):
    schedule: DoseSchedule


class ActivateRequest(BaseModel):
    prescription_id: str


class StripBindResponse(BaseModel):
    medication_id: str
    strip_url: str
    ring_color: str
    chime_id: str


class VoiceCloneResponse(BaseModel):
    prescription_id: str
    language: Literal["ta", "hi", "en"]
    provider: Literal["elevenlabs", "local_cue"]
    audio_key: str
    audio_urls: AudioUrls
    cached: bool = False
    fallback_reason: str | None = None


class VerifyStripResponse(BaseModel):
    match: bool
    detected_medication_id: str | None = None
    expected_medication_id: str


class HandoffCreateRequest(BaseModel):
    prescription_id: str


class HandoffCreateResponse(BaseModel):
    token: str
    expires_at: str
    expires_in_seconds: int


class HealthProvider(BaseModel):
    name: str
    model: str | None = None
    configured: bool
    fallback: str


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    providers: dict[str, HealthProvider]
