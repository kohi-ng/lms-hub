"""Group 1: SQLite migration tests (empty DB, idempotency, legacy v1 migration)."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from backend.db import get_connection, init_db


def test_migration_on_empty_db_and_idempotency(tmp_path: Path) -> None:
    db_path = tmp_path / "fresh.db"
    applied1 = init_db(db_path)
    assert "001_init" in applied1 and "002_library_boards" in applied1

    applied2 = init_db(db_path)
    assert applied2 == []

    with get_connection(db_path) as conn:
        tables = {
            r[0]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
        }
        views = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='view'")}

    expected_tables = {
        "schema_migrations",
        "subjects",
        "lessons",
        "resources",
        "questions",
        "mcq_options",
        "rubric_criteria",
        "attempts",
        "answers",
        "answer_criteria",
        "attachments",
        "reviews",
        "exports",
        "sync_logs",
    }
    assert expected_tables.issubset(tables)
    assert views == {"v_lesson_progress", "v_subject_stats"}


def test_migration_preserves_legacy_v1_data_and_creates_backup(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE subjects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            semester TEXT NOT NULL DEFAULT 'HK1 2026-2027',
            instructor TEXT NOT NULL DEFAULT '',
            accent_color TEXT NOT NULL DEFAULT '#2563eb',
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL DEFAULT '2026-12-15T00:00:00Z',
            updated_at TEXT NOT NULL DEFAULT '2026-12-15T00:00:00Z'
        );
        CREATE TABLE assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'homework',
            status TEXT NOT NULL DEFAULT 'pending',
            due_at TEXT,
            score REAL,
            max_score REAL DEFAULT 10.0,
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '2026-12-15T00:00:00Z',
            updated_at TEXT NOT NULL DEFAULT '2026-12-15T00:00:00Z'
        );
        INSERT INTO schema_meta VALUES ('schema_version', '1');
        INSERT INTO subjects (code, name, accent_color, description, status)
        VALUES ('KTCT', 'Kinh tế Chính trị', '#2563eb', 'Mô tả KTCT', 'active'),
               ('CSDL', 'Cơ sở dữ liệu', '#059669', 'Mô tả CSDL', 'archived');
        INSERT INTO assignments (subject_id, title, score) VALUES (1, 'BT 1', 9.0), (2, 'Lab 1', NULL);
        """
    )
    conn.commit()
    conn.close()

    applied = init_db(db_path)
    assert "001_init" in applied and "002_library_boards" in applied
    assert init_db(db_path) == []

    backups = list(tmp_path.glob("legacy.db.pre-migrate-*"))
    assert len(backups) == 1

    with get_connection(db_path) as v2_conn:
        subjects = {
            r["id"]: dict(r)
            for r in v2_conn.execute("SELECT id, title, color, active FROM subjects").fetchall()
        }
        assert set(subjects.keys()) == {"KTCT", "CSDL"}
        assert subjects["KTCT"]["title"] == "Kinh tế Chính trị"
        assert subjects["KTCT"]["active"] == 1
        assert subjects["CSDL"]["active"] == 0

        assert v2_conn.execute("SELECT COUNT(*) FROM legacy_subjects").fetchone()[0] == 2
        assert v2_conn.execute("SELECT COUNT(*) FROM legacy_assignments").fetchone()[0] == 2
        assert v2_conn.execute("PRAGMA foreign_key_check").fetchall() == []
