"""SQLite storage for CueDose (stdlib sqlite3, single-file, no ORM)."""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS prescriptions (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
    language TEXT NOT NULL DEFAULT 'en',
    extractor TEXT,
    extractor_model TEXT,
    analyzer TEXT,
    analyzer_version TEXT,
    used_fallback INTEGER NOT NULL DEFAULT 0,
    fallback_reason TEXT,
    extraction_json TEXT,
    analysis_json TEXT,
    voice_id TEXT,
    voice_provider TEXT,
    voice_model TEXT,
    audio_key TEXT,
    audio_urls_json TEXT,
    created_at TEXT NOT NULL,
    published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_prescriptions_status ON prescriptions(status);

CREATE TABLE IF NOT EXISTS rx_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prescription_id TEXT NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
    line_id TEXT NOT NULL,
    line_no INTEGER NOT NULL,
    raw_text TEXT,
    extraction_json TEXT,
    analysis_json TEXT,
    needs_review INTEGER NOT NULL DEFAULT 0,
    confidence REAL
);

CREATE TABLE IF NOT EXISTS medications (
    id TEXT PRIMARY KEY,
    prescription_id TEXT NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
    line_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    dose_per_intake REAL NOT NULL DEFAULT 0,
    morning REAL NOT NULL DEFAULT 0,
    noon REAL NOT NULL DEFAULT 0,
    night REAL NOT NULL DEFAULT 0,
    meal_timing TEXT NOT NULL DEFAULT 'anytime',
    safety_warning TEXT NOT NULL DEFAULT '',
    needs_review INTEGER NOT NULL DEFAULT 0,
    raw_frequency TEXT,
    raw_meal_timing TEXT,
    ring_color TEXT NOT NULL DEFAULT '#F3E7CC',
    chime_id TEXT NOT NULL DEFAULT 'soft-bell',
    strip_path TEXT,
    strip_url TEXT
);
CREATE INDEX IF NOT EXISTS idx_medications_prescription ON medications(prescription_id);

CREATE TABLE IF NOT EXISTS voice_runs (
    audio_key TEXT PRIMARY KEY,
    prescription_id TEXT NOT NULL,
    language TEXT NOT NULL,
    provider TEXT NOT NULL,
    voice_id TEXT,
    scripts_hash TEXT NOT NULL,
    scripts_json TEXT NOT NULL,
    audio_urls_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voice_runs_prescription ON voice_runs(prescription_id);

CREATE TABLE IF NOT EXISTS verification_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    prescription_id TEXT,
    expected_medication_id TEXT,
    detected_medication_id TEXT,
    match INTEGER NOT NULL,
    provider TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS handoff_tokens (
    token_hash TEXT PRIMARY KEY,
    prescription_id TEXT NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_handoff_prescription ON handoff_tokens(prescription_id);
"""

TABLES = (
    "handoff_tokens",
    "verification_log",
    "voice_runs",
    "medications",
    "rx_lines",
    "prescriptions",
)


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def connection(db_path: Path | str) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(db_path), timeout=20.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: Path | str) -> None:
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    with connection(db_path) as conn:
        conn.executescript(SCHEMA)


def clear_all(db_path: Path | str) -> None:
    with connection(db_path) as conn:
        for table in TABLES:
            conn.execute(f"DELETE FROM {table}")
        conn.execute("DELETE FROM sqlite_sequence")


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


def get_prescription(db_path: Path | str, prescription_id: str) -> dict[str, Any] | None:
    with connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM prescriptions WHERE id = ?", (prescription_id,)
        ).fetchone()
        return row_to_dict(row)


def get_published(db_path: Path | str) -> dict[str, Any] | None:
    with connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM prescriptions WHERE status = 'published' ORDER BY published_at DESC LIMIT 1"
        ).fetchone()
        return row_to_dict(row)


def get_medications(db_path: Path | str, prescription_id: str) -> list[dict[str, Any]]:
    with connection(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM medications WHERE prescription_id = ? ORDER BY sort_order, rowid",
            (prescription_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def get_medication(db_path: Path | str, medication_id: str) -> dict[str, Any] | None:
    with connection(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM medications WHERE id = ?", (medication_id,)
        ).fetchone()
        return row_to_dict(row)


def any_needs_review(db_path: Path | str, prescription_id: str) -> bool:
    with connection(db_path) as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS c FROM medications WHERE prescription_id = ? AND needs_review = 1",
            (prescription_id,),
        ).fetchone()
        return bool(row and row["c"])


def rx_med_from_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "dose_per_intake": float(row["dose_per_intake"]),
        "schedule": {
            "morning": float(row["morning"]),
            "noon": float(row["noon"]),
            "night": float(row["night"]),
        },
        "meal_timing": row["meal_timing"],
        "safety_warning": row["safety_warning"],
        "needs_review": bool(row["needs_review"]),
    }


def plan_med_from_row(row: dict[str, Any]) -> dict[str, Any]:
    data = rx_med_from_row(row)
    data.update(
        {
            "ring_color": row["ring_color"],
            "chime_id": row["chime_id"],
            "strip_url": row["strip_url"],
        }
    )
    return data


def analysis_meta_from_row(row: dict[str, Any], meds: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "extractor": row["extractor"] or "sample_fixture",
        "extractor_model": row["extractor_model"],
        "analyzer": row["analyzer"] or "rules",
        "analyzer_version": row["analyzer_version"] or "rules-v1",
        "used_fallback": bool(row["used_fallback"]),
        "fallback_reason": row["fallback_reason"],
        "needs_review": any(bool(m.get("needs_review")) for m in (meds or [])),
        "voice_provider": row.get("voice_provider"),
    }


def parse_json(value: str | None, default: Any = None) -> Any:
    if not value:
        return default
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default
