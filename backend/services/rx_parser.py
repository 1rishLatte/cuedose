"""Rx pipeline orchestrator: extract (Gemini) -> analyze (Adaption/rules) -> finalize.

Provider failures are never silent: each outcome carries provenance and the
fallback reason. Registered provider keys only need env values; no code change.
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import db
from config import Settings
from schemas import (
    AnalysisMeta,
    AnalyzedMedication,
    RxAnalysis,
    RxExtraction,
)
from services.adaption_analyzer import AdaptionAnalyzer, AnalyzerError
from services.gemini_extractor import (
    ExtractionError,
    FixtureExtractor,
    GeminiExtractor,
)
from services.rule_analyzer import RuleAnalyzer
from services.safety_rules import finalize_medications


@dataclass
class ParseOutcome:
    prescription_id: str
    extraction: RxExtraction
    analysis: RxAnalysis
    medications: list[dict[str, Any]]
    meta: AnalysisMeta


class RxPipeline:
    def __init__(
        self,
        settings: Settings,
        *,
        extractor: Any | None = None,
        analyzer: Any | None = None,
        rule_analyzer: RuleAnalyzer | None = None,
    ) -> None:
        self.settings = settings
        self.fixture = FixtureExtractor()
        self.rule_analyzer = rule_analyzer or RuleAnalyzer()
        if extractor is not None:
            self.extractor = extractor
        elif settings.gemini_configured:
            self.extractor = GeminiExtractor(settings)
        else:
            self.extractor = self.fixture
        if analyzer is not None:
            self.analyzer = analyzer
        elif settings.adaption_configured:
            self.analyzer = AdaptionAnalyzer(settings)
        else:
            self.analyzer = None

    async def parse(
        self,
        image_bytes: bytes | None,
        mime_type: str | None,
        prescription_id: str,
    ) -> ParseOutcome:
        reasons: list[str] = []

        # ---- Stage 1: extraction -----------------------------------------
        extractor_provider = getattr(self.extractor, "provider", "")
        if extractor_provider == "gemini":
            try:
                extraction = await self.extractor.extract(image_bytes or b"", mime_type)
                extractor_name = "gemini"
                extractor_model = (
                    getattr(self.extractor, "active_model", None)
                    or getattr(self.extractor, "model", self.settings.gemini_model)
                )
            except ExtractionError as exc:
                # Never substitute demo medicines for a real prescription photo. Returning the
                # sample fixture here would silently show the wrong drugs when vision fails.
                raise ExtractionError(str(exc)) from exc
        else:
            extraction = self.fixture.extract()
            extractor_name = "sample_fixture"
            extractor_model = self.fixture.model
            reasons.append("gemini_not_configured: sample extraction fixture used")

        # ---- Stage 2: shorthand analysis ---------------------------------
        used_adaption = False
        analyzer_version = self.rule_analyzer.version
        if self.analyzer is not None:
            try:
                analysis = await self.analyzer.analyze(extraction, prescription_id)
            except AnalyzerError as exc:
                analysis = self.rule_analyzer.analyze(extraction, prescription_id)
                reasons.append(f"adaption_fallback: {exc}")
            else:
                used_adaption = True
                analyzer_version = getattr(self.analyzer, "version", "adaption")
                present = {m.line_id for m in analysis.medications}
                missing = [line for line in extraction.lines if line.line_id not in present]
                if missing:
                    patch = self.rule_analyzer.analyze(
                        RxExtraction(lines=missing), prescription_id
                    )
                    by_line: dict[str, AnalyzedMedication] = {
                        m.line_id: m for m in analysis.medications
                    }
                    for patched in patch.medications:
                        patched.needs_review = True
                        patched.flags = list(dict.fromkeys([*patched.flags, "adaption_incomplete"]))
                        by_line[patched.line_id] = patched
                    analysis = RxAnalysis(
                        schema_version="rx-analysis/v1",
                        medications=[
                            by_line[line.line_id]
                            for line in extraction.lines
                            if line.line_id in by_line
                        ],
                        unresolved=[*analysis.unresolved, *patch.unresolved],
                    )
                    reasons.append(
                        "adaption_incomplete_lines: " + ",".join(line.line_id for line in missing)
                    )
        else:
            analysis = self.rule_analyzer.analyze(extraction, prescription_id)
            reasons.append("adaption_not_configured: deterministic rules used")

        analyzer_name = "adaption" if used_adaption else "rules"
        needs_review = any(
            med.needs_review
            or med.schedule.morning + med.schedule.noon + med.schedule.night <= 0
            for med in analysis.medications
        ) or bool(analysis.unresolved)

        # ---- Stage 3: deterministic finalizer ----------------------------
        medications = finalize_medications(
            extraction, analysis, prescription_id=prescription_id
        )
        meta = AnalysisMeta(
            extractor=extractor_name,
            extractor_model=extractor_model,
            analyzer=analyzer_name,
            analyzer_version=analyzer_version,
            used_fallback=bool(reasons),
            fallback_reason="; ".join(reasons) if reasons else None,
            needs_review=needs_review,
            voice_provider=None,
        )
        return ParseOutcome(
            prescription_id=prescription_id,
            extraction=extraction,
            analysis=analysis,
            medications=medications,
            meta=meta,
        )

    def sample_outcome(
        self, prescription_id: str, fixed_ids: list[str] | None = None
    ) -> ParseOutcome:
        """Deterministic fixture -> rules -> finalizer path used by demo seed."""
        extraction = self.fixture.extract()
        analysis = self.rule_analyzer.analyze(extraction, prescription_id)
        medications = finalize_medications(
            extraction, analysis, prescription_id=prescription_id, fixed_ids=fixed_ids
        )
        needs_review = any(m["needs_review"] for m in medications)
        meta = AnalysisMeta(
            extractor="sample_fixture",
            extractor_model=self.fixture.model,
            analyzer="rules",
            analyzer_version=self.rule_analyzer.version,
            used_fallback=True,
            fallback_reason="Demo seed: deterministic sample extraction + local rules",
            needs_review=needs_review,
            voice_provider=None,
        )
        return ParseOutcome(
            prescription_id=prescription_id,
            extraction=extraction,
            analysis=analysis,
            medications=medications,
            meta=meta,
        )


def _insert_medication(conn: Any, prescription_id: str, med: dict[str, Any]) -> None:
    schedule = med["schedule"]
    conn.execute(
        """
        INSERT INTO medications (
            id, prescription_id, line_id, sort_order, name, dose_per_intake,
            morning, noon, night, meal_timing, safety_warning, needs_review,
            raw_frequency, raw_meal_timing, ring_color, chime_id, strip_path, strip_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            med["id"],
            prescription_id,
            med.get("line_id"),
            int(med.get("sort_order", 0)),
            med["name"],
            float(med["dose_per_intake"]),
            float(schedule["morning"]),
            float(schedule["noon"]),
            float(schedule["night"]),
            med["meal_timing"],
            med["safety_warning"],
            1 if med.get("needs_review") else 0,
            med.get("raw_frequency"),
            med.get("raw_meal_timing"),
            med.get("ring_color", "#F3E7CC"),
            med.get("chime_id", "soft-bell"),
            med.get("strip_path"),
            med.get("strip_url"),
        ),
    )


def save_draft(db_path: Path | str, outcome: ParseOutcome) -> None:
    """Insert the parsed prescription as the only draft (previous drafts archived)."""
    meta = outcome.meta
    analysis_by_line = {m.line_id: m for m in outcome.analysis.medications}
    with db.connection(db_path) as conn:
        conn.execute(
            "UPDATE prescriptions SET status = 'archived' WHERE status = 'draft'"
        )
        conn.execute(
            """
            INSERT INTO prescriptions (
                id, status, language, extractor, extractor_model, analyzer,
                analyzer_version, used_fallback, fallback_reason, extraction_json,
                analysis_json, created_at
            ) VALUES (?, 'draft', 'en', ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                outcome.prescription_id,
                meta.extractor,
                meta.extractor_model,
                meta.analyzer,
                meta.analyzer_version,
                1 if meta.used_fallback else 0,
                meta.fallback_reason,
                outcome.extraction.model_dump_json(),
                outcome.analysis.model_dump_json(),
                db.utcnow(),
            ),
        )
        for index, line in enumerate(outcome.extraction.lines):
            analyzed = analysis_by_line.get(line.line_id)
            conn.execute(
                """
                INSERT INTO rx_lines (
                    prescription_id, line_id, line_no, raw_text, extraction_json,
                    analysis_json, needs_review, confidence
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    outcome.prescription_id,
                    line.line_id,
                    index,
                    line.raw_text,
                    line.model_dump_json(),
                    analyzed.model_dump_json() if analyzed else None,
                    1 if (analyzed and analyzed.needs_review) else 0,
                    line.confidence,
                ),
            )
        for med in outcome.medications:
            _insert_medication(conn, outcome.prescription_id, med)


def new_prescription_id() -> str:
    return f"rx_{uuid.uuid4().hex[:12]}"
