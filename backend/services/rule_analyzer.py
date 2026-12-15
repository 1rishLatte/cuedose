"""Deterministic Indian prescription shorthand analyzer (rules-v1).

Implements the same input/output contract as AdaptionAnalyzer. It is the
fallback adapter when Adaption is not configured or fails; it never expands
unclear shorthand into a guessed schedule.
"""
from __future__ import annotations

import re
from typing import Any

from schemas import (
    AnalyzedMedication,
    DoseSchedule,
    ExtractedLine,
    MealTiming,
    RxAnalysis,
    RxExtraction,
)

VERSION = "rules-v1"

_UNICODE_FRACTIONS = {
    "½": " 1/2 ",
    "¼": " 1/4 ",
    "¾": " 3/4 ",
    "⅓": " 1/3 ",
    "⅔": " 2/3 ",
    "⅛": " 1/8 ",
}

_FREQ_TOKENS: dict[str, tuple[float, float, float]] = {
    "OD": (1, 0, 0),
    "OM": (1, 0, 0),
    "AM": (1, 0, 0),
    "MORNING": (1, 0, 0),
    "BD": (1, 0, 1),
    "BID": (1, 0, 1),
    "TDS": (1, 1, 1),
    "TID": (1, 1, 1),
    "QID": (1, 1, 1),
    "QDS": (1, 1, 1),
    "HS": (0, 0, 1),
    "ON": (0, 0, 1),
    "PM": (0, 0, 1),
    "NIGHT": (0, 0, 1),
    "BEDTIME": (0, 0, 1),
    "NOON": (0, 1, 0),
    "AFTERNOON": (0, 1, 0),
    "EVENING": (0, 1, 0),
}

_SOS_TOKENS = {"SOS", "PRN", "ASNEEDED", "WHENEVERREQUIRED"}

_TRIPLET_RE = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?(?:\s*/\s*[0-9]+)?)\s*[-–—]\s*"
    r"([0-9]+(?:\.[0-9]+)?(?:\s*/\s*[0-9]+)?)\s*[-–—]\s*"
    r"([0-9]+(?:\.[0-9]+)?(?:\s*/\s*[0-9]+)?)\s*$"
)

_DOSE_PREFIX_RE = re.compile(
    r"^\s*([0-9]+(?:\.[0-9]+)?(?:\s*/\s*[0-9]+)?)\s*"
    r"(?:TAB(?:LET)?S?|CAP(?:SULE)?S?|TABS?)?\s*"
    r"([A-Z]+)\b"
)


def _prepare(raw: str | None) -> str:
    if not raw:
        return ""
    text = str(raw)
    for glyph, replacement in _UNICODE_FRACTIONS.items():
        text = text.replace(glyph, replacement)
    text = text.replace("‐", "-").replace("‑", "-").replace("–", "-").replace("—", "-")
    upper = text.upper()
    upper = re.sub(r"(?<=\b[A-Z])\.(?=[A-Z]\b)", "", upper)  # O.D. -> OD
    return re.sub(r"\s+", " ", upper).strip()


def _number(token: str) -> float:
    token = token.replace(" ", "")
    if "/" in token:
        numerator, denominator = token.split("/", 1)
        den = float(denominator)
        if den == 0:
            raise ValueError("zero denominator")
        return float(numerator) / den
    return float(token)


def parse_schedule(raw: str | None) -> tuple[tuple[float, float, float], list[str], str | None]:
    """Return ((morning, noon, night), flags, rule_note)."""
    text = _prepare(raw)
    if not text:
        return (0.0, 0.0, 0.0), ["missing_frequency"], None

    compact = re.sub(r"[^A-Z]", "", text)
    if compact in _SOS_TOKENS or any(token in compact for token in ("SOS", "PRN", "ASNEEDED")):
        return (0.0, 0.0, 0.0), ["as_needed_requires_review"], "as-needed (SOS/PRN) needs caregiver review"

    match = _TRIPLET_RE.match(text)
    if match:
        try:
            values = tuple(_number(match.group(i)) for i in range(1, 4))
        except (ValueError, ZeroDivisionError):
            return (0.0, 0.0, 0.0), ["invalid_schedule"], None
        flags: list[str] = []
        if any(value > 4 for value in values):
            flags.append("dose_out_of_range")
        if sum(values) <= 0:
            flags.append("empty_triplet")
        if not flags:
            pretty = "-".join(f"{v:g}" for v in values)
            return (values[0], values[1], values[2]), [], f"triplet {pretty}"

    # Plain token, e.g. "OD", "BD PC" (extraction should split meal timing, but be tolerant).
    # Lines with a leading number (e.g. "1/2 HS", "2 BD") are handled by the dose-prefix
    # branch below so the multiplier is not lost when compacting to letters.
    tokens = text.split()
    has_digits = bool(re.search(r"\d", text))
    token_compact = re.sub(r"[^A-Z]", "", text)
    if not has_digits and token_compact in _FREQ_TOKENS:
        return _FREQ_TOKENS[token_compact], [], f"{token_compact} shorthand"
    if tokens and tokens[0] in _FREQ_TOKENS:
        return _FREQ_TOKENS[tokens[0]], [], f"{tokens[0]} shorthand"

    # Dose prefix + frequency token, e.g. "1/2 HS", "2 BD", "1 TAB OD".
    dose_match = _DOSE_PREFIX_RE.match(text)
    if dose_match:
        try:
            multiplier = _number(dose_match.group(1))
        except (ValueError, ZeroDivisionError):
            multiplier = 0.0
        token = dose_match.group(2)
        if token in _FREQ_TOKENS and multiplier > 0:
            base = _FREQ_TOKENS[token]
            values = tuple(round(v * multiplier, 4) for v in base)
            flags = ["qid_mapped_to_three_slots"] if token in {"QID", "QDS"} else []
            if any(v > 4 for v in values):
                flags.append("dose_out_of_range")
            return (values[0], values[1], values[2]), flags, f"{dose_match.group(1)} × {token}"

    return (0.0, 0.0, 0.0), ["unresolved_shorthand"], None


def parse_meal_timing(raw: str | None) -> tuple[MealTiming, str | None]:
    text = _prepare(raw).replace(".", "")
    compact = re.sub(r"[^A-Z]", "", text)
    if not compact:
        return "anytime", None
    if compact in {"WF", "WITHFOOD", "WITHMEALS", "WITHMEAL", "TAKEWITHFOOD"} or "WITHFOOD" in compact:
        return "with_food", "with_food shorthand"
    if compact in {"AC", "BF", "BEFOREFOOD", "BEFOREMEALS", "BEFOREMEAL", "EMPTYSTOMACH"} or "BEFOREFOOD" in compact:
        return "before_food", "before_food shorthand"
    if compact in {"PC", "AF", "AFTERFOOD", "AFTERMEALS", "AFTERMEAL"} or "AFTERFOOD" in compact:
        return "after_food", "after_food shorthand"
    return "anytime", None


def _analyze_line(line: ExtractedLine) -> AnalyzedMedication:
    (morning, noon, night), flags, rule = parse_schedule(line.frequency_raw)
    meal, meal_rule = parse_meal_timing(line.meal_timing_raw)

    if line.confidence < 0.6:
        flags.append("low_extraction_confidence")

    total = morning + noon + night
    needs_review = (
        total <= 0
        or bool(flags)
        or "unresolved_shorthand" in flags
        or "invalid_schedule" in flags
        or "as_needed_requires_review" in flags
    )
    name = (line.name or "").strip() or "Unnamed medicine"

    return AnalyzedMedication(
        line_id=line.line_id,
        name=name,
        dose_per_intake=max(morning, noon, night),
        schedule=DoseSchedule(morning=morning, noon=noon, night=night),
        meal_timing=meal,
        confidence=line.confidence,
        needs_review=needs_review,
        flags=list(dict.fromkeys(flags)),
        normalization={
            "frequency_raw": line.frequency_raw,
            "meal_timing_raw": line.meal_timing_raw,
            "frequency_rule": rule,
            "meal_rule": meal_rule,
        },
    )


class RuleAnalyzer:
    provider = "rules"
    version = VERSION

    def analyze(self, extraction: RxExtraction, prescription_id: str | None = None) -> RxAnalysis:
        medications = [_analyze_line(line) for line in extraction.lines]
        unresolved: list[dict[str, Any]] = [
            {"line_id": med.line_id, "flags": med.flags}
            for med in medications
            if med.schedule.morning + med.schedule.noon + med.schedule.night <= 0
        ]
        return RxAnalysis(
            schema_version="rx-analysis/v1",
            medications=medications,
            unresolved=unresolved,
        )
