"""Configuration settings for lms-hub."""

from __future__ import annotations

import os
from pathlib import Path

APP_NAME = "lms-hub"
APP_VERSION = os.getenv("APP_VERSION", "0.1.0")
IMAGE_TAG = os.getenv("IMAGE_TAG", "local-dev")
GIT_SHA = os.getenv("GIT_SHA", "dev")

DB_PATH = Path(os.getenv("LMS_DB_PATH", "/app/data/lms.db"))
UPLOADS_DIR = Path(os.getenv("LMS_UPLOADS_DIR", "/app/data/uploads"))
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
