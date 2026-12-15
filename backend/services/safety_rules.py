"""Deterministic safety guardrails + finalizer (never delegated to an LLM)."""
from __future__ import annotations

import uuid
from typing import Any

from schemas import AnalyzedMedication, RxAnalysis, RxExtraction

RING_COLORS = ["#22C55E", "#FF5A36", "#F59E0B", "#F3E7CC"]
CHIME_IDS = ["soft-bell", "bright-chime", "deep-gong"]
ALLOWED_CHIMES = tuple(CHIME_IDS)

_SAFETY_RULES: list[tuple[tuple[str, ...], str]] = [
    (
        ("paracetamol", "dolo", "crocin", "calpol", "acetaminophen"),
        "Paracetamol: do not exceed 4 g in 24 hours; avoid alcohol.",
    ),
    (
        ("telmisartan", "telma", "losartan", "amlodipine", "olmesartan", "ramipril", "atenolol", "metoprolol"),
        "Blood-pressure medicine: may cause dizziness; stand up slowly and monitor BP.",
    ),
    (
        ("metformin", "glycomet", "glimepiride", "gliclazide", "glibenclamide", "sitagliptin", "vildagliptin"),
        "Diabetes medicine: risk of low blood sugar; take with food and carry sugar.",
    ),
    (
        ("aspirin", "ecosprin", "warfarin", "clopidogrel", "apixaban", "rivaroxaban"),
        "Blood thinner: bleeding risk; do not skip or double doses.",
    ),
    (
        ("amoxicillin", "augmentin", "azithromycin", "azee", "cefixime", "taxim", "levofloxacin"),
        "Antibiotic: complete the full prescribed course even if you feel better.",
    ),
    (
        ("atorvastatin", "rosuvastatin", "storvas", "rosuvas"),
        "Statin: report unexplained muscle pain to your doctor.",
    ),
]

UNCLEAR_SCHEDULE_WARNING = "Schedule unclear — confirm with prescriber before taking."


def base_safety_warning(name: str) -> str:
    lower = (name or "").lower()
    for keywords, warning in _SAFETY_RULES:
        if any(keyword in lower for keyword in keywords):
            return warning
    return "Take exactly as prescribed; confirm with your doctor or pharmacist if unsure."


def build_safety_warning(name: str, needs_review: bool) -> str:
    base = base_safety_warning(name)
    if needs_review:
        return f"{UNCLEAR_SCHEDULE_WARNING} {base}"
    return base


def finalize_medications(
    extraction: RxExtraction,
    analysis: RxAnalysis,
    *,
    prescription_id: str,
    fixed_ids: list[str] | None = None,
) -> list[dict[str, Any]]:
    by_line: dict[str, AnalyzedMedication] = {m.line_id: m for m in analysis.medications}
    result: list[dict[str, Any]] = []

    for index, line in enumerate(extraction.lines):
        analyzed = by_line.get(line.line_id)
        if analyzed is None:
            analyzed = AnalyzedMedication(
                line_id=line.line_id,
                name=line.name,
                dose_per_intake=0,
                schedule={"morning": 0, "noon": 0, "night": 0},  # type: ignore[arg-type]
                meal_timing="anytime",
                confidence=line.confidence,
                needs_review=True,
                flags=["missing_analysis"],
            )
        schedule = analyzed.schedule.as_dict()
        total = schedule["morning"] + schedule["noon"] + schedule["night"]
        needs_review = bool(
            analyzed.needs_review
            or total <= 0
            or line.confidence < 0.6
        )
        name = (line.name or analyzed.name or "").strip() or "Unnamed medicine"
        dose = max(schedule.values()) if total > 0 else float(analyzed.dose_per_intake or 0)
        med_id = fixed_ids[index] if fixed_ids and index < len(fixed_ids) else f"med_{uuid.uuid4().hex[:10]}"

        result.append(
            {
                "id": med_id,
                "line_id": line.line_id,
                "sort_order": index,
                "name": name,
                "dose_per_intake": round(float(dose), 4),
                "schedule": {k: round(float(v), 4) for k, v in schedule.items()},
                "meal_timing": analyzed.meal_timing,
                "safety_warning": build_safety_warning(name, needs_review),
                "needs_review": needs_review,
                "raw_frequency": line.frequency_raw,
                "raw_meal_timing": line.meal_timing_raw,
                "ring_color": RING_COLORS[index % len(RING_COLORS)],
                "chime_id": CHIME_IDS[index % len(CHIME_IDS)],
                "flags": list(analyzed.flags),
                "confidence": line.confidence,
            }
        )
    return result
