"""Tests for migration 002_library_boards on a populated 001_init database."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from backend.config import MIGRATIONS_DIR
from backend.db import get_connection, init_db


def test_migration_002_upgrades_001_db_without_data_loss(tmp_path: Path) -> None:
    db_path = tmp_path / "v001.db"
    sql_001 = (MIGRATIONS_DIR / "001_init.sql").read_text(encoding="utf-8")

    conn = sqlite3.connect(str(db_path))
    conn.executescript(sql_001)
    conn.execute("INSERT INTO schema_migrations VALUES ('001_init', '2026-12-15T00:00:00Z')")
    conn.execute(
        """
        INSERT INTO subjects (id, title, description, color, sort_order, active, source_dir, created_at, updated_at)
        VALUES ('CHEM201', 'Hóa Phân Tích', 'Desc', '#477de8', 1, 1, 'CHEM201_HoaPhanTich', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')
        """
    )
    conn.execute(
        """
        INSERT INTO lessons (id, subject_id, code, title, summary, sort_order, active, source_dir, created_at, updated_at)
        VALUES (1, 'CHEM201', 'L01', 'Axit Bazo', '', 1, 1, 'CHEM201_HoaPhanTich/L01_Axit', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')
        """
    )
    conn.execute(
        """
        INSERT INTO resources (scope, subject_id, lesson_id, kind, title, rel_path, is_default, active)
        VALUES ('lesson', 'CHEM201', 1, 'markdown', 'lecture.md', 'CHEM201_HoaPhanTich/L01_Axit/lecture.md', 1, 1)
        """
    )
    conn.execute(
        """
        INSERT INTO questions (id, lesson_id, qid, type, sort_order, points, prompt_md, active)
        VALUES (1, 1, 'Q02', 'constructed', 1, 8.0, 'Tinh pH', 1)
        """
    )
    conn.execute(
        """
        INSERT INTO attempts (id, lesson_id, attempt_no, mode, status, started_at)
        VALUES (1, 1, 1, 'practice', 'in_progress', '2026-12-15T00:00:00Z')
        """
    )
    conn.execute(
        """
        INSERT INTO answers (id, attempt_id, question_id, text_answer, grade_status)
        VALUES (1, 1, 1, 'Tra loi cu', 'answered')
        """
    )
    conn.execute(
        """
        INSERT INTO attachments (answer_id, filename, mime, rel_path, size_bytes, created_at)
        VALUES (1, 'Q02_p1.png', 'image/png', 'submissions/CHEM201/draft_attempt_1/Q02_p1.png', 123, '2026-12-15T00:00:00Z')
        """
    )
    conn.commit()
    conn.close()

    # Run migration 002 (and any subsequent migrations)
    applied1 = init_db(db_path)
    assert "002_library_boards" in applied1

    # Idempotent 2nd run
    applied2 = init_db(db_path)
    assert applied2 == []

    # Pre-migrate backup created
    assert len(list(tmp_path.glob("v001.db.pre-migrate-*"))) == 1

    with get_connection(db_path) as c:
        res_row = dict(c.execute("SELECT * FROM resources").fetchone())
        assert res_row["title"] == "lecture.md"
        assert res_row["origin"] == "scan"
        assert res_row["display_title"] is None
        assert res_row["trashed_at"] is None

        att_row = dict(c.execute("SELECT * FROM attachments").fetchone())
        assert att_row["filename"] == "Q02_p1.png"
        assert att_row["source"] == "upload"
        assert att_row["page_no"] is None

        ans_row = dict(c.execute("SELECT * FROM answers").fetchone())
        assert ans_row["text_answer"] == "Tra loi cu"

        # boards table exists and works
        c.execute(
            """
            INSERT INTO boards (answer_id, doc_json, rev, images_rev, pages, items_count, updated_at, created_at)
            VALUES (1, '{"version":2,"pages":[{"version":1,"items":[]}]}', 1, 0, 1, 0, '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')
            """
        )
        c.commit()
        assert c.execute("SELECT COUNT(*) FROM boards").fetchone()[0] == 1
        assert c.execute("PRAGMA foreign_key_check").fetchall() == []
