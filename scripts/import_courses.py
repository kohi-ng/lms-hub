#!/usr/bin/env python3
"""CLI wrapper for lms-hub course importer (reuses backend.importer.import_courses)."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.importer import import_courses  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Import courses/ from Drive data directory into lms-hub SQLite."
    )
    parser.add_argument(
        "--drive-dir",
        type=Path,
        default=None,
        help="Path to drive_data directory containing courses/ (default: LMS_DRIVE_DIR).",
    )
    parser.add_argument(
        "--db-path",
        type=Path,
        default=None,
        help="Path to SQLite database file (default: LMS_DB_PATH).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate and report summary without modifying the database.",
    )
    args = parser.parse_args(argv)

    result = import_courses(
        drive_dir=args.drive_dir,
        db_path=args.db_path,
        dry_run=args.dry_run,
    )

    mode_label = "DRY-RUN" if args.dry_run else "APPLY"
    print(f"=== LMS Hub Course Import ({mode_label}) ===")
    print(f"{'Hạng mục':<18} | {'Số lượng':>8}")
    print("-" * 29)
    print(f"{'Môn học':<18} | {result['subjects']:>8}")
    print(f"{'Bài học':<18} | {result['lessons']:>8}")
    print(f"{'Câu hỏi':<18} | {result['questions']:>8}")
    print(f"{'Tài nguyên':<18} | {result['resources']:>8}")
    print(f"{'Lỗi (error)':<18} | {len(result['errors']):>8}")
    print(f"{'Cảnh báo':<18} | {len(result['warnings']):>8}")
    print(f"{'Thời gian (ms)':<18} | {result['duration_ms']:>8}")

    if result["warnings"]:
        print("\nCảnh báo:")
        for item in result["warnings"]:
            print(f"  [WARN] {item['target']}: {item['message']}")

    if result["errors"]:
        print("\nLỗi:")
        for item in result["errors"]:
            print(f"  [ERR]  {item['target']}: {item['message']}")
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
