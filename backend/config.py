"""Dynamic configuration settings for lms-hub."""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from datetime import timedelta, timezone
from pathlib import Path

APP_NAME = "lms-hub"
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def _parse_bool(raw: str | None, default: bool = False) -> bool:
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _parse_tz_offset(raw: str | None, default: float = 7.0) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        val = float(raw.strip())
        if -12.0 <= val <= 14.0:
            return val
    except ValueError:
        pass
    return default


def _parse_float_min(raw: str | None, default: float, minimum: float) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        val = float(raw.strip())
        if math.isfinite(val) and val >= minimum:
            return val
    except ValueError:
        pass
    return default


def _parse_export_ext(raw: str | None, default: str = "md") -> str:
    if not raw:
        return default
    ext = raw.strip().lower().lstrip(".")
    if ext in ("md", "txt"):
        return ext
    return default


@dataclass(frozen=True)
class Settings:
    app_name: str
    app_version: str
    image_tag: str
    git_sha: str
    db_path: Path
    uploads_dir: Path
    drive_dir: Path
    export_ext: str
    export_mcq_only: bool
    tz_offset_hours: float
    tz: timezone
    frontend_dir: Path
    auto_sync_enabled: bool
    auto_sync_interval_sec: float
    auto_sync_debounce_sec: float


def get_settings() -> Settings:
    """Read current settings dynamically from environment variables."""
    tz_offset = _parse_tz_offset(os.getenv("LMS_TZ_OFFSET_HOURS"), default=7.0)
    return Settings(
        app_name=APP_NAME,
        app_version=os.getenv("APP_VERSION", "2.0.0"),
        image_tag=os.getenv("IMAGE_TAG", "local-dev"),
        git_sha=os.getenv("GIT_SHA", "dev"),
        db_path=Path(os.getenv("LMS_DB_PATH", "/app/data/lms.db")),
        uploads_dir=Path(os.getenv("LMS_UPLOADS_DIR", "/app/data/uploads")),
        drive_dir=Path(os.getenv("LMS_DRIVE_DIR", "/app/drive_data")),
        export_ext=_parse_export_ext(os.getenv("LMS_EXPORT_EXT"), default="md"),
        export_mcq_only=_parse_bool(os.getenv("LMS_EXPORT_MCQ_ONLY"), default=False),
        tz_offset_hours=tz_offset,
        tz=timezone(timedelta(hours=tz_offset)),
        frontend_dir=FRONTEND_DIR,
        auto_sync_enabled=_parse_bool(os.getenv("LMS_AUTO_SYNC_ENABLED"), default=True),
        auto_sync_interval_sec=_parse_float_min(
            os.getenv("LMS_AUTO_SYNC_INTERVAL_SEC"), default=15.0, minimum=0.05
        ),
        auto_sync_debounce_sec=_parse_float_min(
            os.getenv("LMS_AUTO_SYNC_DEBOUNCE_SEC"), default=3.0, minimum=0.0
        ),
    )


# Backward-compatible module-level constants (static fallbacks; runtime code uses get_settings()).
APP_VERSION = os.getenv("APP_VERSION", "2.0.0")
IMAGE_TAG = os.getenv("IMAGE_TAG", "local-dev")
GIT_SHA = os.getenv("GIT_SHA", "dev")
DB_PATH = Path(os.getenv("LMS_DB_PATH", "/app/data/lms.db"))
UPLOADS_DIR = Path(os.getenv("LMS_UPLOADS_DIR", "/app/data/uploads"))
DRIVE_DIR = Path(os.getenv("LMS_DRIVE_DIR", "/app/drive_data"))
