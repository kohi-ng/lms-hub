"""Shared pytest fixtures for lms-hub tests."""

from __future__ import annotations

import json
import shutil
import struct
import zlib
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.db import init_db
from backend.main import app

SAMPLE_COURSES_DIR = Path(__file__).resolve().parent.parent / "docs" / "sample_courses"


def make_png_bytes(width: int = 2, height: int = 2) -> bytes:
    """Create a minimal valid 2x2 PNG image in memory."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack("!I", len(data))
            + tag
            + data
            + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw_rows = b"".join(b"\x00" + b"\x20\x60\xd0" * width for _ in range(height))
    ihdr = struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw_rows))
        + chunk(b"IEND", b"")
    )


def make_jpeg_bytes() -> bytes:
    """Create minimal bytes starting with valid JPEG SOI+APP0 magic."""
    return b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


def make_webp_bytes() -> bytes:
    """Create minimal bytes with valid RIFF/WEBP header."""
    payload = b"VP8 \x04\x00\x00\x00\x00\x00\x00\x00"
    return b"RIFF" + struct.pack("<I", 4 + len(payload)) + b"WEBP" + payload


@pytest.fixture()
def env_paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    db_path = tmp_path / "data" / "lms.db"
    drive_dir = tmp_path / "drive_data"
    (drive_dir / "courses").mkdir(parents=True, exist_ok=True)
    (drive_dir / "submissions").mkdir(parents=True, exist_ok=True)
    (drive_dir / "reviews").mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("LMS_DB_PATH", str(db_path))
    monkeypatch.setenv("LMS_DRIVE_DIR", str(drive_dir))
    monkeypatch.setenv("LMS_UPLOADS_DIR", str(tmp_path / "data" / "uploads"))
    monkeypatch.setenv("LMS_EXPORT_EXT", "md")
    monkeypatch.setenv("LMS_EXPORT_MCQ_ONLY", "false")
    monkeypatch.setenv("LMS_TZ_OFFSET_HOURS", "7")
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "false")

    init_db(db_path=db_path)
    return {"root": tmp_path, "db_path": db_path, "drive_dir": drive_dir}


@pytest.fixture()
def client(env_paths: dict[str, Path]) -> TestClient:
    with TestClient(app) as tc:
        yield tc


def copy_sample_course(drive_dir: Path) -> Path:
    dest = drive_dir / "courses" / "CHEM201_HoaPhanTich"
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(SAMPLE_COURSES_DIR / "CHEM201_HoaPhanTich", dest)
    return dest


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
