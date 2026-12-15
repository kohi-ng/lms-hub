"""Group 3: Anti-leak tests ensuring answers/rubrics/explanations never reach student endpoints."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.importer import import_courses
from tests.conftest import copy_sample_course, write_json

FORBIDDEN_KEYS = {
    "correct",
    "correct_key",
    "is_correct",
    "reference_solution",
    "rubric",
    "explanation",
    "explanation_md",
    "grading",
    "secret_extra_field",
}


def _find_forbidden_keys(obj: Any, path: str = "$") -> list[str]:
    hits: list[str] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in FORBIDDEN_KEYS:
                hits.append(f"{path}.{k}")
            hits.extend(_find_forbidden_keys(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            hits.extend(_find_forbidden_keys(item, f"{path}[{idx}]"))
    return hits


def test_student_lesson_endpoint_strips_all_grading_and_extra_fields(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    subj_dir = copy_sample_course(env_paths["drive_dir"])
    lesson_path = subj_dir / "L01_CanBangAxitBazo" / "lesson.json"
    import json

    raw = json.loads(lesson_path.read_text(encoding="utf-8"))
    raw["secret_extra_field"] = "TOP_SECRET"
    raw["questions"][0]["secret_extra_field"] = "HIDDEN_ANSWER"
    write_json(lesson_path, raw)

    assert import_courses()["errors"] == []

    resp = client.get("/api/lessons/CHEM201/L01")
    assert resp.status_code == 200
    payload = resp.json()

    assert _find_forbidden_keys(payload) == []
    serialized = json.dumps(payload, ensure_ascii=False)
    assert "TOP_SECRET" not in serialized
    assert "HIDDEN_ANSWER" not in serialized
    assert "Mức không: $H_2PO_4^-$" not in serialized
    assert "Chọn đúng mức không" not in serialized


def test_exam_mode_rejects_check_and_hides_answers_until_submit(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    att = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "exam"}).json()
    att_id = att["id"]
    assert _find_forbidden_keys(att) == []

    client.put(f"/api/attempts/{att_id}/answers/Q01", json={"choice_key": "B"})

    check_resp = client.post(f"/api/attempts/{att_id}/answers/Q01/check", json={"choice_key": "B"})
    assert check_resp.status_code == 400
    assert check_resp.json()["error"]["code"] == "INVALID_INPUT"

    get_resp = client.get(f"/api/attempts/{att_id}").json()
    assert _find_forbidden_keys(get_resp) == []
