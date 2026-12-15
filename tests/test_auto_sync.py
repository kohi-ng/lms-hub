"""Auto-Sync watcher, debounce, serialization lock, mount resilience, and status API tests."""

from __future__ import annotations

import asyncio
import os
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import watcher as watcher_mod
from backend.config import get_settings
from backend.importer import import_courses as real_import_courses
from backend.main import app
from backend.watcher import AutoSyncManager
from tests.conftest import copy_sample_course, write_json


def _wait_until(predicate, timeout: float = 5.0, interval: float = 0.05) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False


def test_auto_sync_detects_new_course_automatically(
    env_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "true")
    monkeypatch.setenv("LMS_AUTO_SYNC_INTERVAL_SEC", "0.05")
    monkeypatch.setenv("LMS_AUTO_SYNC_DEBOUNCE_SEC", "0.05")

    with TestClient(app) as tc:
        st0 = tc.get("/api/sync/status").json()
        assert st0["enabled"] is True
        assert st0["running"] is True
        assert st0["sync_version"] == 0
        assert tc.get("/api/subjects").json()["count"] == 0

        # Drop new course into courses/ without calling POST /api/sync/courses
        copy_sample_course(env_paths["drive_dir"])

        ok = _wait_until(lambda: tc.get("/api/sync/status").json()["sync_version"] >= 1, timeout=5.0)
        assert ok, f"Auto-sync did not pick up new course: {tc.get('/api/sync/status').json()}"

        st1 = tc.get("/api/sync/status").json()
        assert st1["sync_version"] == 1
        assert st1["last_trigger"] == "auto"
        assert st1["last_sync_at"] is not None
        assert st1["last_error"] is None
        assert st1["last_courses_result"]["subjects"] == 1
        assert st1["last_courses_result"]["lessons"] == 1
        assert st1["last_courses_result"]["changed"] is True

        # Verify DB populated & /lms prefix works
        assert tc.get("/api/subjects").json()["count"] == 1
        assert tc.get("/api/lessons/CHEM201/L01").status_code == 200
        assert tc.get("/lms/api/sync/status").json()["sync_version"] == 1


def test_auto_sync_detects_new_review_and_does_not_reimport(
    env_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "true")
    monkeypatch.setenv("LMS_AUTO_SYNC_INTERVAL_SEC", "0.05")
    monkeypatch.setenv("LMS_AUTO_SYNC_DEBOUNCE_SEC", "0.05")

    copy_sample_course(env_paths["drive_dir"])

    with TestClient(app) as tc:
        # Wait for initial auto-import of CHEM201
        assert _wait_until(lambda: tc.get("/api/subjects").json()["count"] == 1, timeout=5.0)
        ver_after_course = tc.get("/api/sync/status").json()["sync_version"]

        # Create & submit attempt (Q01 MCQ + Q02 constructed -> awaiting_review)
        att = tc.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "exam"}).json()
        att_id = att["id"]
        tc.put(f"/api/attempts/{att_id}/answers/Q01", json={"choice_key": "B"})
        tc.put(f"/api/attempts/{att_id}/answers/Q02", json={"text_answer": "pH = 4.66"})
        sub = tc.post(f"/api/attempts/{att_id}/submit").json()
        assert sub["status"] == "awaiting_review"

        # Drop *.review.json into reviews/CHEM201/ without calling POST /api/sync/reviews
        review_file = env_paths["drive_dir"] / "reviews" / "CHEM201" / "L01_attempt01.review.json"
        write_json(
            review_file,
            {
                "schema_version": "1.0",
                "lesson_key": "CHEM201::L01",
                "attempt_no": 1,
                "results": [
                    {
                        "question_id": "Q02",
                        "ocr_transcript": "",
                        "criteria_breakdown": [
                            {"criterion": "C1", "score": 3, "max_score": 3, "comment": "Đúng"},
                            {"criterion": "C2", "score": 2, "max_score": 2, "comment": "Đúng"},
                            {"criterion": "C3", "score": 3, "max_score": 3, "comment": "Đúng"},
                        ],
                        "overall_feedback": "Tốt",
                        "next_hint": "",
                    }
                ],
            },
        )

        ok = _wait_until(
            lambda: tc.get(f"/api/attempts/{att_id}").json()["status"] == "graded",
            timeout=5.0,
        )
        assert ok, f"Auto-sync did not grade attempt: {tc.get('/api/sync/status').json()}"

        assert not review_file.exists()
        assert review_file.with_name("L01_attempt01.imported.json").is_file()

        st_graded = tc.get("/api/sync/status").json()
        assert st_graded["sync_version"] == ver_after_course + 1
        assert st_graded["last_reviews_result"]["imported"] == 1
        assert tc.get(f"/api/attempts/{att_id}").json()["total_score"] == 10.0

        # Wait several poll intervals and confirm it does NOT re-import or bump sync_version again
        time.sleep(0.25)
        st_later = tc.get("/api/sync/status").json()
        assert st_later["sync_version"] == st_graded["sync_version"]


def test_auto_sync_debounce_waits_until_file_settles(
    env_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "true")
    monkeypatch.setenv("LMS_AUTO_SYNC_INTERVAL_SEC", "0.05")
    monkeypatch.setenv("LMS_AUTO_SYNC_DEBOUNCE_SEC", "0.25")

    call_count = 0

    def counting_import(*args, **kwargs):
        nonlocal call_count
        call_count += 1
        return real_import_courses(*args, **kwargs)

    monkeypatch.setattr(watcher_mod, "import_courses", counting_import)

    with TestClient(app) as tc:
        subj_dir = copy_sample_course(env_paths["drive_dir"])
        lecture_path = subj_dir / "L01_CanBangAxitBazo" / "lecture.md"

        # Continuously modify lecture.md faster than debounce_sec (0.08s < 0.25s)
        for i in range(4):
            time.sleep(0.08)
            lecture_path.write_text(f"# Bài giảng phiên bản {i}\n", encoding="utf-8")

        # Still mid-burst: debounce must have prevented premature sync
        assert call_count == 0

        # Now stop editing and wait for debounce settle + sync
        ok = _wait_until(lambda: call_count >= 1, timeout=5.0)
        assert ok
        time.sleep(0.2)
        assert call_count == 1

        lesson = tc.get("/api/lessons/CHEM201/L01").json()
        assert "phiên bản 3" in lesson["lecture_md"]


def test_auto_sync_and_manual_sync_are_serialized(
    env_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "false")
    copy_sample_course(env_paths["drive_dir"])

    guard = threading.Lock()
    active = 0
    max_concurrent = 0
    invocations = 0

    def slow_import(*args, **kwargs):
        nonlocal active, max_concurrent, invocations
        with guard:
            active += 1
            invocations += 1
            if active > max_concurrent:
                max_concurrent = active
        try:
            time.sleep(0.12)
            return real_import_courses(*args, **kwargs)
        finally:
            with guard:
                active -= 1

    monkeypatch.setattr(watcher_mod, "import_courses", slow_import)

    async def _run_parallel() -> None:
        mgr = AutoSyncManager()
        await mgr.start()
        try:
            await asyncio.gather(
                mgr.run_courses_sync(trigger="auto"),
                mgr.run_courses_sync(trigger="manual"),
                mgr.run_courses_sync(trigger="auto"),
            )
        finally:
            await mgr.stop()

    asyncio.run(_run_parallel())
    assert invocations == 3
    assert max_concurrent == 1, f"Expected strict serialization (max_concurrent=1), got {max_concurrent}"


def test_auto_sync_tolerates_missing_drive_and_recovers(
    env_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    missing_drive = env_paths["root"] / "unmounted_drive"
    monkeypatch.setenv("LMS_DRIVE_DIR", str(missing_drive))
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "true")
    monkeypatch.setenv("LMS_AUTO_SYNC_INTERVAL_SEC", "0.05")
    monkeypatch.setenv("LMS_AUTO_SYNC_DEBOUNCE_SEC", "0.05")

    with TestClient(app) as tc:
        # Worker must report last_error without crashing
        ok_err = _wait_until(lambda: tc.get("/api/sync/status").json()["last_error"] is not None, timeout=3.0)
        assert ok_err
        st_err = tc.get("/api/sync/status").json()
        assert st_err["running"] is True
        assert tc.get("/api/health").status_code == 200

        # Restore drive mount and drop a course -> worker recovers automatically
        (missing_drive / "courses").mkdir(parents=True, exist_ok=True)
        (missing_drive / "reviews").mkdir(parents=True, exist_ok=True)
        copy_sample_course(missing_drive)

        ok_rec = _wait_until(
            lambda: tc.get("/api/sync/status").json()["last_error"] is None
            and tc.get("/api/sync/status").json()["sync_version"] >= 1,
            timeout=5.0,
        )
        assert ok_rec, f"Auto-sync did not recover after mount restored: {tc.get('/api/sync/status').json()}"
        assert tc.get("/api/subjects").json()["count"] == 1


def test_auto_sync_disabled_and_default_env_values(
    env_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Verify defaults when env vars are unset
    monkeypatch.delenv("LMS_AUTO_SYNC_ENABLED", raising=False)
    monkeypatch.delenv("LMS_AUTO_SYNC_INTERVAL_SEC", raising=False)
    monkeypatch.delenv("LMS_AUTO_SYNC_DEBOUNCE_SEC", raising=False)
    defaults = get_settings()
    assert defaults.auto_sync_enabled is True
    assert defaults.auto_sync_interval_sec == 15.0
    assert defaults.auto_sync_debounce_sec == 3.0

    # Verify explicitly disabled worker never starts or auto-imports
    monkeypatch.setenv("LMS_AUTO_SYNC_ENABLED", "false")
    monkeypatch.setenv("LMS_AUTO_SYNC_INTERVAL_SEC", "0.05")
    monkeypatch.setenv("LMS_AUTO_SYNC_DEBOUNCE_SEC", "0.05")

    with TestClient(app) as tc:
        st = tc.get("/api/sync/status").json()
        assert st["enabled"] is False
        assert st["running"] is False

        copy_sample_course(env_paths["drive_dir"])
        time.sleep(0.25)

        st2 = tc.get("/api/sync/status").json()
        assert st2["sync_version"] == 0
        assert tc.get("/api/subjects").json()["count"] == 0

        # Manual sync still works and updates status/sync_version
        man = tc.post("/api/sync/courses")
        assert man.status_code == 200
        assert man.json()["changed"] is True
        st3 = tc.get("/api/sync/status").json()
        assert st3["sync_version"] == 1
        assert st3["last_trigger"] == "manual"

        # Second manual sync with no changes does NOT bump sync_version
        man2 = tc.post("/api/sync/courses")
        assert man2.status_code == 200
        assert man2.json()["changed"] is False
        assert tc.get("/api/sync/status").json()["sync_version"] == 1
