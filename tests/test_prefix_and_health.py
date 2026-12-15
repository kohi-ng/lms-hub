"""Groups 9 & 10: /lms prefix middleware parity and /api/health drive_writable checks."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.importer import import_courses
from tests.conftest import copy_sample_course


def test_lms_prefix_middleware_matches_unprefixed_routes(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    h1 = client.get("/api/health")
    h2 = client.get("/lms/api/health")
    assert h1.status_code == 200 and h2.status_code == 200
    assert h1.json()["status"] == h2.json()["status"] == "ok"
    assert h1.json()["db_ok"] is True and h2.json()["db_ok"] is True

    s1 = client.get("/api/subjects")
    s2 = client.get("/lms/api/subjects")
    assert s1.status_code == 200 and s2.status_code == 200
    assert s1.json()["count"] == s2.json()["count"] == 1
    assert s1.json()["subjects"][0]["id"] == s2.json()["subjects"][0]["id"] == "CHEM201"

    idx1 = client.get("/")
    idx2 = client.get("/lms")
    idx3 = client.get("/lms/")
    assert idx1.status_code == 200
    assert idx2.status_code == 200
    assert idx3.status_code == 200


def test_health_reports_drive_writable_true_and_false(
    env_paths: dict[str, Path], client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    r_ok = client.get("/api/health")
    assert r_ok.status_code == 200
    assert r_ok.json()["drive_writable"] is True

    # Read-only drive_dir -> drive_writable: False, app stays up
    drive_dir = env_paths["drive_dir"]
    os.chmod(drive_dir, 0o555)
    try:
        r_ro = client.get("/api/health")
        assert r_ro.status_code == 200
        assert r_ro.json()["drive_writable"] is False
        assert r_ro.json()["db_ok"] is True
    finally:
        os.chmod(drive_dir, 0o755)

    # Non-existent drive_dir -> drive_writable: False, app stays up
    monkeypatch.setenv("LMS_DRIVE_DIR", str(env_paths["root"] / "missing_drive"))
    r_missing = client.get("/api/health")
    assert r_missing.status_code == 200
    assert r_missing.json()["drive_writable"] is False
