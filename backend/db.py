"""SQLite WAL database initialization, seeding, and query helpers for lms-hub."""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from typing import Any

from backend.config import DB_PATH, UPLOADS_DIR

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    semester TEXT NOT NULL DEFAULT 'HK1 2026-2027',
    instructor TEXT NOT NULL DEFAULT '',
    accent_color TEXT NOT NULL DEFAULT '#2563eb',
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'homework',
    status TEXT NOT NULL DEFAULT 'pending',
    due_at TEXT,
    score REAL,
    max_score REAL DEFAULT 10.0,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_assignments_subject_id
    ON assignments(subject_id);
"""

SAMPLE_SUBJECTS: list[dict[str, Any]] = [
    {
        "code": "KTCT",
        "name": "Kinh tế Chính trị Mác - Lênin",
        "semester": "HK1 2026-2027",
        "instructor": "TS. Nguyễn Minh Tuấn",
        "accent_color": "#2563eb",
        "description": "Ôn tập chương trình lý luận, trắc nghiệm và bài tập tình huống kinh tế thị trường.",
        "status": "active",
        "assignments": [
            {
                "title": "Trắc nghiệm Chương 2: Hàng hóa, thị trường và vai trò chủ thể",
                "kind": "quiz",
                "status": "graded",
                "due_at": "2026-12-18T16:59:00Z",
                "score": 9.0,
                "max_score": 10.0,
                "notes": "Đã hoàn thành 27/30 câu đúng.",
            },
            {
                "title": "Bài tập phân tích giá trị thặng dư & tuần hoàn tư bản",
                "kind": "homework",
                "status": "in_progress",
                "due_at": "2026-12-22T16:59:00Z",
                "score": None,
                "max_score": 10.0,
                "notes": "Đang hoàn thiện ví dụ minh họa thực tế.",
            },
        ],
    },
    {
        "code": "CSDL",
        "name": "Cơ sở dữ liệu",
        "semester": "HK1 2026-2027",
        "instructor": "ThS. Trần Quốc Bảo",
        "accent_color": "#059669",
        "description": "Thiết kế lược đồ ER, chuẩn hóa 3NF/BCNF và thực hành truy vấn SQL.",
        "status": "active",
        "assignments": [
            {
                "title": "Lab 04: Chuẩn hóa lược đồ quan hệ quản lý thư viện",
                "kind": "homework",
                "status": "submitted",
                "due_at": "2026-12-19T16:59:00Z",
                "score": None,
                "max_score": 10.0,
                "notes": "Đã nộp file sơ đồ ERD và script SQL.",
            },
            {
                "title": "Kiểm tra giữa kỳ thực hành SQL & Indexing",
                "kind": "exam",
                "status": "pending",
                "due_at": "2026-12-26T09:00:00Z",
                "score": None,
                "max_score": 10.0,
                "notes": "Ôn tập JOIN, CTE, Window Functions và B-Tree index.",
            },
        ],
    },
    {
        "code": "TAHT",
        "name": "Tiếng Anh học thuật",
        "semester": "HK1 2026-2027",
        "instructor": "Cô Lê Hồng Nhung",
        "accent_color": "#7c3aed",
        "description": "Kỹ năng đọc hiểu học thuật, viết luận lập luận và từ vựng chuyên ngành.",
        "status": "active",
        "assignments": [
            {
                "title": "Reading Quiz Unit 5: Technology & Higher Education",
                "kind": "quiz",
                "status": "graded",
                "due_at": "2026-12-16T16:59:00Z",
                "score": 8.5,
                "max_score": 10.0,
                "notes": "Tốt phần skimming & inference.",
            },
            {
                "title": "Academic Essay Draft (500 words): AI in Self-Study",
                "kind": "homework",
                "status": "pending",
                "due_at": "2026-12-24T16:59:00Z",
                "score": None,
                "max_score": 10.0,
                "notes": "Cần trích dẫn ít nhất 2 nguồn học thuật.",
            },
        ],
    },
    {
        "code": "PLDC",
        "name": "Pháp luật đại cương",
        "semester": "HK1 2026-2027",
        "instructor": "ThS. Phạm Văn Hùng",
        "accent_color": "#d97706",
        "description": "Khái quát hệ thống pháp luật Việt Nam, luật dân sự, lao động và hợp đồng.",
        "status": "active",
        "assignments": [
            {
                "title": "Đọc tài liệu: Nguyên tắc giao kết hợp đồng dân sự",
                "kind": "reading",
                "status": "submitted",
                "due_at": "2026-12-17T16:59:00Z",
                "score": None,
                "max_score": 10.0,
                "notes": "Đã tóm tắt các điều khoản chính.",
            },
            {
                "title": "Bài tập tình huống: Trách nhiệm bồi thường thiệt hại ngoài hợp đồng",
                "kind": "homework",
                "status": "in_progress",
                "due_at": "2026-12-27T16:59:00Z",
                "score": None,
                "max_score": 10.0,
                "notes": "Chuẩn bị lập luận căn cứ Bộ luật Dân sự 2015.",
            },
        ],
    },
]


def get_connection() -> sqlite3.Connection:
    """Open a SQLite connection configured for WAL mode and safe concurrency."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(str(DB_PATH), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def init_db() -> None:
    """Initialize schema and idempotently seed sample multi-subject data once."""
    with get_connection() as conn:
        conn.executescript(SCHEMA_SQL)

        seeded_row = conn.execute(
            "SELECT value FROM schema_meta WHERE key = 'seeded_sample_data'"
        ).fetchone()
        subject_count = conn.execute("SELECT COUNT(*) FROM subjects").fetchone()[0]

        if seeded_row is None and subject_count == 0:
            for subj in SAMPLE_SUBJECTS:
                cur = conn.execute(
                    """
                    INSERT INTO subjects (code, name, semester, instructor, accent_color, description, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        subj["code"],
                        subj["name"],
                        subj["semester"],
                        subj["instructor"],
                        subj["accent_color"],
                        subj["description"],
                        subj["status"],
                    ),
                )
                subject_id = cur.lastrowid
                for item in subj["assignments"]:
                    conn.execute(
                        """
                        INSERT INTO assignments (subject_id, title, kind, status, due_at, score, max_score, notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            subject_id,
                            item["title"],
                            item["kind"],
                            item["status"],
                            item["due_at"],
                            item["score"],
                            item["max_score"],
                            item["notes"],
                        ),
                    )

            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', '1')"
            )
            conn.execute(
                "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('seeded_sample_data', '1')"
            )
            conn.commit()
        else:
            conn.execute(
                "INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', '1')"
            )
            conn.commit()


def check_db_health() -> dict[str, Any]:
    """Verify SQLite connectivity, WAL mode, row counts, and file size."""
    with get_connection() as conn:
        conn.execute("SELECT 1").fetchone()
        journal_mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        subjects_count = conn.execute("SELECT COUNT(*) FROM subjects").fetchone()[0]
        assignments_count = conn.execute("SELECT COUNT(*) FROM assignments").fetchone()[0]

    size_bytes = DB_PATH.stat().st_size if DB_PATH.exists() else 0
    return {
        "status": "ok",
        "path": str(DB_PATH),
        "journal_mode": str(journal_mode).lower(),
        "size_bytes": size_bytes,
        "subjects_count": subjects_count,
        "assignments_count": assignments_count,
    }


def _build_subject_payload(
    subject_row: sqlite3.Row,
    assignment_rows: list[sqlite3.Row],
) -> dict[str, Any]:
    assignments = [dict(row) for row in assignment_rows]
    total = len(assignments)
    completed = sum(1 for a in assignments if a["status"] in ("submitted", "graded"))
    pending = total - completed

    data = dict(subject_row)
    data["total_assignments"] = total
    data["completed_assignments"] = completed
    data["pending_assignments"] = pending
    data["assignments"] = assignments
    return data


def list_subjects(status: str | None = None) -> list[dict[str, Any]]:
    """Return subjects with nested assignments and summary counters."""
    with get_connection() as conn:
        if status:
            subject_rows = conn.execute(
                "SELECT * FROM subjects WHERE status = ? ORDER BY id ASC",
                (status,),
            ).fetchall()
        else:
            subject_rows = conn.execute(
                "SELECT * FROM subjects ORDER BY id ASC"
            ).fetchall()

        if not subject_rows:
            return []

        subject_ids = [row["id"] for row in subject_rows]
        placeholders = ",".join("?" for _ in subject_ids)
        assignment_rows = conn.execute(
            f"""
            SELECT * FROM assignments
            WHERE subject_id IN ({placeholders})
            ORDER BY CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at ASC, id ASC
            """,
            subject_ids,
        ).fetchall()

    by_subject: dict[int, list[sqlite3.Row]] = defaultdict(list)
    for row in assignment_rows:
        by_subject[row["subject_id"]].append(row)

    return [_build_subject_payload(s, by_subject[s["id"]]) for s in subject_rows]


def get_subject_by_code(code: str) -> dict[str, Any] | None:
    """Return a single subject by code (case-insensitive) with its assignments."""
    with get_connection() as conn:
        subject_row = conn.execute(
            "SELECT * FROM subjects WHERE UPPER(code) = UPPER(?)",
            (code,),
        ).fetchone()
        if subject_row is None:
            return None

        assignment_rows = conn.execute(
            """
            SELECT * FROM assignments
            WHERE subject_id = ?
            ORDER BY CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at ASC, id ASC
            """,
            (subject_row["id"],),
        ).fetchall()

    return _build_subject_payload(subject_row, assignment_rows)
