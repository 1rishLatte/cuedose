"""Localized voice scripts derived ONLY from finalized medication records.

The content hash of these scripts is part of the audio cache key, so editing a
schedule, medicine name, meal timing, or language invalidates old audio.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any, Mapping

CLIPS: tuple[str, ...] = ("morning", "noon", "night", "match_confirm", "mismatch_warn")
SLOTS: tuple[str, ...] = ("morning", "noon", "night")
LANGUAGES: tuple[str, ...] = ("ta", "hi", "en")
SCRIPT_VERSION = "v1"

_SLOT_OPENERS: dict[str, dict[str, str]] = {
    "en": {
        "morning": "Good morning. It is time for your morning medicine.",
        "noon": "It is noon. It is time for your afternoon medicine.",
        "night": "Good evening. It is time for your night medicine.",
    },
    "hi": {
        "morning": "सुप्रभात। सुबह की दवा का समय हो गया है।",
        "noon": "दोपहर हो गई है। दोपहर की दवा का समय है।",
        "night": "शुभ संध्या। रात की दवा का समय हो गया है।",
    },
    "ta": {
        "morning": "காலை வணக்கம். காலை மருந்து எடுக்கும் நேரம்.",
        "noon": "மதியம் வந்துவிட்டது. மதிய மருந்து எடுக்கும் நேரம்.",
        "night": "மாலை வணக்கம். இரவு மருந்து எடுக்கும் நேரம்.",
    },
}

_SLOT_CLOSERS: dict[str, str] = {
    "en": "After taking it, check your strip with the camera.",
    "hi": "दवा लेने के बाद कैमरे से पत्ती जाँचें।",
    "ta": "மருந்து எடுத்த பிறகு கேமராவால் ஸ்டிரிப்பை சரிபார்க்கவும்.",
}

_MEAL_PHRASES: dict[str, dict[str, str]] = {
    "en": {
        "before_food": " before food",
        "after_food": " after food",
        "with_food": " with food",
        "anytime": "",
    },
    "hi": {
        "before_food": " खाने से पहले",
        "after_food": " खाने के बाद",
        "with_food": " खाने के साथ",
        "anytime": "",
    },
    "ta": {
        "before_food": " சாப்பாட்டுக்கு முன்",
        "after_food": " சாப்பாட்டுக்குப் பின்",
        "with_food": " சாப்பாட்டுடன்",
        "anytime": "",
    },
}

_UNIT_PHRASES: dict[str, dict[float, str]] = {
    "en": {0.25: "a quarter tablet", 0.5: "half a tablet", 1.0: "one tablet", 1.5: "one and a half tablets", 2.0: "two tablets"},
    "hi": {0.25: "एक चौथाई गोली", 0.5: "आधी गोली", 1.0: "एक गोली", 1.5: "डेढ़ गोली", 2.0: "दो गोलियाँ"},
    "ta": {0.25: "கால் மாத்திரை", 0.5: "அரை மாத்திரை", 1.0: "ஒரு மாத்திரை", 1.5: "ஒன்றரை மாத்திரை", 2.0: "இரண்டு மாத்திரைகள்"},
}

_FEEDBACK: dict[str, dict[str, str]] = {
    "en": {
        "match_confirm": "Correct medicine. That is the right strip. Take your dose now.",
        "mismatch_warn": "Stop. That is not the right strip. Look at the picture of the correct strip and try again.",
    },
    "hi": {
        "match_confirm": "सही दवा। यह सही पत्ती है। अब अपनी खुराक लें।",
        "mismatch_warn": "रुकिए। यह सही पत्ती नहीं है। सही पत्ती की तस्वीर देखें और फिर कोशिश करें।",
    },
    "ta": {
        "match_confirm": "சரியான மருந்து. இதுதான் சரியான ஸ்டிரிப். இப்போது உங்கள் மருந்தை எடுத்துக்கொள்ளுங்கள்.",
        "mismatch_warn": "நிற்கவும். இது சரியான ஸ்டிரிப் அல்ல. சரியான ஸ்டிரிப்பின் படத்தைப் பார்த்து மீண்டும் முயற்சிக்கவும்.",
    },
}


def _schedule_value(med: Mapping[str, Any], slot: str) -> float:
    if slot in med and med[slot] is not None:
        return float(med[slot])
    schedule = med.get("schedule") or {}
    return float(schedule.get(slot, 0) or 0)


def _units_phrase(units: float, language: str) -> str:
    table = _UNIT_PHRASES[language]
    if units in table:
        return table[units]
    if language == "en":
        return f"{units:g} tablets"
    if language == "hi":
        return f"{units:g} गोलियाँ"
    return f"{units:g} மாத்திரைகள்"


def build_scripts(medications: list[Mapping[str, Any]], language: str) -> dict[str, str]:
    """Build the five spoken/written clips for a finalized regimen."""
    if language not in LANGUAGES:
        raise ValueError(f"unsupported language: {language}")
    scripts: dict[str, str] = {}
    for slot in SLOTS:
        parts = [_SLOT_OPENERS[language][slot]]
        items: list[str] = []
        for med in medications:
            units = _schedule_value(med, slot)
            if units <= 0:
                continue
            name = str(med.get("name") or "medicine").strip()
            meal_key = str(med.get("meal_timing") or "anytime")
            meal = _MEAL_PHRASES[language].get(meal_key, "")
            unit_phrase = _units_phrase(units, language)
            if language == "en":
                phrase = f"Take {unit_phrase} of {name}{meal}."
            elif language == "hi":
                phrase = f"{name} की {unit_phrase}{meal} लें।"
            else:
                phrase = f"{name} {unit_phrase}{meal} எடுத்துக்கொள்ளுங்கள்."
            items.append(phrase)
        if items:
            parts.extend(items)
            parts.append(_SLOT_CLOSERS[language])
        scripts[slot] = " ".join(parts)
    scripts["match_confirm"] = _FEEDBACK[language]["match_confirm"]
    scripts["mismatch_warn"] = _FEEDBACK[language]["mismatch_warn"]
    return scripts


def canonical_scripts(scripts: Mapping[str, str]) -> str:
    return json.dumps(
        {clip: scripts.get(clip, "") for clip in CLIPS},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )


def scripts_hash(scripts: Mapping[str, str]) -> str:
    return hashlib.sha256(canonical_scripts(scripts).encode("utf-8")).hexdigest()


def audio_key_for(
    scripts: Mapping[str, str],
    language: str,
    voice_id: str | None,
    model_id: str | None,
    *,
    provider: str = "elevenlabs",
) -> str:
    payload = "|".join(
        [
            scripts_hash(scripts),
            language,
            provider,
            voice_id or "local_cue",
            model_id or "cue",
            SCRIPT_VERSION,
        ]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def audio_urls_for(audio_key: str) -> dict[str, str]:
    return {clip: f"/static/audio/{audio_key}/{clip}.mp3" for clip in CLIPS}
