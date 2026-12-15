"""Group 4: Attempt lifecycle, concurrency (8 threads), autosave, MCQ instant check, submit."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi.testclient import TestClient

from backend.importer import import_courses
from backend.service import create_or_resume_attempt
from tests.conftest import copy_sample_course


def test_create_resume_autosave_check_and_submit(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    r1 = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "practice", "time_limit_sec": 900})
    assert r1.status_code == 200
    att1 = r1.json()
    assert att1["attempt_no"] == 1
    assert att1["resumed"] is False
    assert att1["time_limit_sec"] == 900

    # Calling POST /api/attempts again resumes the existing in_progress attempt.
    r2 = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "practice"})
    assert r2.status_code == 200
    att2 = r2.json()
    assert att2["id"] == att1["id"]
    assert att2["attempt_no"] == 1
    assert att2["resumed"] is True

    # Autosave Q02 and elapsed_sec
    put_r = client.put(
        f"/api/attempts/{att1['id']}/answers/Q02",
        json={"text_answer": "Mức không H2PO4-, H2O...", "elapsed_sec": 125},
    )
    assert put_r.status_code == 200
    assert put_r.json()["grade_status"] == "answered"
    assert put_r.json()["elapsed_sec"] == 125

    # Instant MCQ check in practice mode
    chk = client.post(
        f"/api/attempts/{att1['id']}/answers/Q01/check",
        json={"choice_key": "B"},
    )
    assert chk.status_code == 200
    chk_data = chk.json()
    assert chk_data["is_correct"] is True
    assert chk_data["correct_key"] == "B"
    assert chk_data["score"] == 2.0
    assert "pH" in chk_data["explanation_md"]

    # Submit attempt
    sub = client.post(f"/api/attempts/{att1['id']}/submit", json={"elapsed_sec": 240})
    assert sub.status_code == 200
    sub_data = sub.json()
    assert sub_data["status"] == "awaiting_review"
    assert sub_data["mcq_score"] == 2.0
    assert sub_data["awaiting"] == ["Q02"]
    assert sub_data["export"]["status"] == "ok"

    # Editing after submit returns 409 CONFLICT
    edit_after = client.put(f"/api/attempts/{att1['id']}/answers/Q02", json={"text_answer": "late"})
    assert edit_after.status_code == 409
    assert edit_after.json()["error"]["code"] == "CONFLICT"


def test_eight_concurrent_threads_create_unique_attempt_numbers(env_paths: dict[str, Path]) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    # Case A: 8 threads calling create_or_resume_attempt(force_new=True) -> attempt_no 1..8, zero collisions
    def _worker_new(_idx: int) -> int:
        att = create_or_resume_attempt(lesson_key="CHEM201::L01", mode="practice", force_new=True)
        return int(att["attempt_no"])

    with ThreadPoolExecutor(max_workers=8) as pool:
        numbers = sorted(pool.map(_worker_new, range(8)))

    assert numbers == [1, 2, 3, 4, 5, 6, 7, 8]


def test_eight_concurrent_threads_resume_without_duplicate_attempt_no(env_paths: dict[str, Path]) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    def _worker_resume(_idx: int) -> tuple[int, int]:
        att = create_or_resume_attempt(lesson_key="CHEM201::L01", mode="practice", force_new=False)
        return (int(att["id"]), int(att["attempt_no"]))

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_worker_resume, range(8)))

    assert len(set(results)) == 1
    assert results[0][1] == 1
