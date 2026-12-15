"""SQLite WAL connection helpers, migration runner, and health checks for lms-hub."""

from __future__ import annotations

import os
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.config import MIGRATIONS_DIR, get_settings


def utc_now_iso() -> str:
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def get_connection(
    db_path: Path | None = None,
    autocommit: bool = False,
) -> sqlite3.Connection:
    """Open a SQLite connection configured for WAL mode and safe concurrency."""
    settings = get_settings()
    target = db_path or settings.db_path
    target.parent.mkdir(parents=True, exist_ok=True)

    conn = sqlite3.connect(
        str(target),
        timeout=15.0,
        isolation_level=None if autocommit else "",
        check_same_thread=False,
    )
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


@contextmanager
def begin_immediate(
    db_path: Path | None = None,
    max_retries: int = 8,
) -> Iterator[sqlite3.Connection]:
    """Run a serialized write transaction using BEGIN IMMEDIATE with busy retry."""
    conn = get_connection(db_path=db_path, autocommit=True)
    try:
        attempt = 0
        while True:
            try:
                conn.execute("BEGIN IMMEDIATE;")
                break
            except sqlite3.OperationalError as exc:
                msg = str(exc).lower()
                if ("locked" in msg or "busy" in msg) and attempt < max_retries:
                    attempt += 1
                    time.sleep(0.05 * attempt)
                    continue
                raise
        try:
            yield conn
            conn.execute("COMMIT;")
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK;")
            raise
    finally:
        conn.close()


def _hot_backup_sqlite(src_path: Path, dst_path: Path) -> None:
    """Perform a consistent online backup of a SQLite database (including WAL pages)."""
    src = sqlite3.connect(str(src_path), timeout=15.0)
    dst = sqlite3.connect(str(dst_path))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()


def _get_existing_tables(conn: sqlite3.Connection) -> set[str]:
    rows = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    return {row["name"] for row in rows}


def _is_legacy_v1_subjects(conn: sqlite3.Connection) -> bool:
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(subjects)").fetchall()}
    return "code" in cols and "name" in cols


def _apply_001_init(conn: sqlite3.Connection, sql_text: str) -> None:
    tables = _get_existing_tables(conn)
    legacy_detected = "subjects" in tables and _is_legacy_v1_subjects(conn)

    if legacy_detected:
        conn.execute("PRAGMA foreign_keys=OFF;")
        if "legacy_subjects" not in tables:
            conn.execute("ALTER TABLE subjects RENAME TO legacy_subjects;")
        if "assignments" in tables and "legacy_assignments" not in tables:
            conn.execute("ALTER TABLE assignments RENAME TO legacy_assignments;")

    conn.executescript(sql_text)
    conn.execute("PRAGMA foreign_keys=ON;")

    if legacy_detected:
        now = utc_now_iso()
        old_rows = conn.execute("SELECT * FROM legacy_subjects ORDER BY id ASC").fetchall()
        migrated = 0
        for row in old_rows:
            code = str(row["code"]).strip()
            if not code:
                continue
            active = 1 if str(row["status"] or "active").lower() == "active" else 0
            conn.execute(
                """
                INSERT OR IGNORE INTO subjects (
                  id, title, description, color, sort_order, active, source_dir, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
                """,
                (
                    code,
                    str(row["name"] or code),
                    str(row["description"] or ""),
                    str(row["accent_color"] or "#477de8"),
                    int(row["id"] or 0),
                    active,
                    str(row["created_at"] or now),
                    str(row["updated_at"] or now),
                ),
            )
            migrated += 1

        legacy_assign_count = 0
        if "legacy_assignments" in _get_existing_tables(conn):
            legacy_assign_count = conn.execute(
                "SELECT COUNT(*) FROM legacy_assignments"
            ).fetchone()[0]

        conn.execute(
            """
            INSERT INTO sync_logs (ts, action, target, level, detail)
            VALUES (?, 'migrate_v1_to_v2', 'lms.db', 'info', ?)
            """,
            (
                now,
                f"Đã di cư {migrated} môn từ bảng subjects v1 sang v2; "
                f"lưu giữ nguyên vẹn legacy_subjects và {legacy_assign_count} dòng legacy_assignments.",
            ),
        )

    fk_errors = conn.execute("PRAGMA foreign_key_check;").fetchall()
    if fk_errors:
        raise RuntimeError(f"Foreign key check failed after 001_init: {fk_errors}")


def run_migrations(db_path: Path | None = None) -> list[str]:
    """Apply pending SQL migrations in order, backing up existing DBs before migrating."""
    settings = get_settings()
    target = db_path or settings.db_path
    target.parent.mkdir(parents=True, exist_ok=True)

    migration_files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    if not migration_files:
        return []

    conn = get_connection(db_path=target)
    try:
        tables_before = _get_existing_tables(conn)
        applied: set[str] = set()
        if "schema_migrations" in tables_before:
            applied = {
                row["version"]
                for row in conn.execute("SELECT version FROM schema_migrations").fetchall()
            }

        pending = [f for f in migration_files if f.stem not in applied]
        if not pending:
            return []

        # Back up existing database with data before running pending migrations.
        has_existing_data = bool(tables_before - {"schema_migrations"})
        if has_existing_data and target.exists() and target.stat().st_size > 0:
            ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
            backup_path = target.parent / f"{target.name}.pre-migrate-{ts}"
            # Avoid filename collision if migrated twice within the same second.
            suffix = 1
            while backup_path.exists():
                backup_path = target.parent / f"{target.name}.pre-migrate-{ts}-{suffix}"
                suffix += 1
            _hot_backup_sqlite(target, backup_path)

        newly_applied: list[str] = []
        for mig_file in pending:
            version = mig_file.stem
            sql_text = mig_file.read_text(encoding="utf-8")
            if version == "001_init":
                _apply_001_init(conn, sql_text)
            else:
                conn.executescript(sql_text)
            conn.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                (version, utc_now_iso()),
            )
            conn.commit()
            newly_applied.append(version)

        return newly_applied
    finally:
        conn.close()


def init_db(db_path: Path | None = None) -> list[str]:
    """Initialize SQLite WAL database and run all pending migrations."""
    return run_migrations(db_path=db_path)


def check_drive_writable(drive_dir: Path | None = None) -> bool:
    """Check whether drive_dir exists and is writable without writing files on Drive."""
    target = drive_dir or get_settings().drive_dir
    try:
        if not target.exists() or not target.is_dir():
            return False
        if not os.access(target, os.W_OK | os.X_OK):
            return False
        st_vfs = os.statvfs(target)
        if hasattr(os, "ST_RDONLY") and (st_vfs.f_flag & os.ST_RDONLY):
            return False
        return True
    except OSError:
        return False


def check_db_health(db_path: Path | None = None) -> dict[str, Any]:
    """Verify SQLite connectivity, WAL mode, row counts, and file size."""
    target = db_path or get_settings().db_path
    with get_connection(db_path=target) as conn:
        conn.execute("SELECT 1").fetchone()
        journal_mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
        subjects_count = conn.execute(
            "SELECT COUNT(*) FROM subjects WHERE active = 1"
        ).fetchone()[0]
        lessons_count = conn.execute(
            "SELECT COUNT(*) FROM lessons WHERE active = 1"
        ).fetchone()[0]
        attempts_count = conn.execute("SELECT COUNT(*) FROM attempts").fetchone()[0]

    size_bytes = target.stat().st_size if target.exists() else 0
    return {
        "status": "ok",
        "path": str(target),
        "journal_mode": str(journal_mode).lower(),
        "size_bytes": size_bytes,
        "subjects_count": subjects_count,
        "lessons_count": lessons_count,
        "attempts_count": attempts_count,
    }


def list_subjects(active_only: bool = True) -> list[dict[str, Any]]:
    """Return subjects with stats from v_subject_stats (backward-compatible fields included)."""
    with get_connection() as conn:
        where_clause = "WHERE s.active = 1" if active_only else ""
        rows = conn.execute(
            f"""
            SELECT
              s.id,
              s.title,
              s.description,
              s.color,
              s.sort_order,
              s.active,
              s.source_dir,
              s.created_at,
              s.updated_at,
              COALESCE(st.total_lessons, 0) AS total_lessons,
              COALESCE(st.completed_lessons, 0) AS completed_lessons,
              COALESCE(st.avg_score_pct, 0.0) AS avg_score_pct
            FROM subjects s
            LEFT JOIN v_subject_stats st ON st.subject_id = s.id
            {where_clause}
            ORDER BY s.sort_order ASC, s.id ASC
            """
        ).fetchall()

    items: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        item["code"] = item["id"]
        item["name"] = item["title"]
        item["accent_color"] = item["color"]
        items.append(item)
    return items


def get_subject_by_code(code: str) -> dict[str, Any] | None:
    """Return a single subject by id (case-insensitive) with stats."""
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT
              s.id,
              s.title,
              s.description,
              s.color,
              s.sort_order,
              s.active,
              s.source_dir,
              s.created_at,
              s.updated_at,
              COALESCE(st.total_lessons, 0) AS total_lessons,
              COALESCE(st.completed_lessons, 0) AS completed_lessons,
              COALESCE(st.avg_score_pct, 0.0) AS avg_score_pct
            FROM subjects s
            LEFT JOIN v_subject_stats st ON st.subject_id = s.id
            WHERE UPPER(s.id) = UPPER(?)
            """,
            (code,),
        ).fetchone()
        if row is None:
            return None
        item = dict(row)
        item["code"] = item["id"]
        item["name"] = item["title"]
        item["accent_color"] = item["color"]
        return item
