"""Group 2: Course importer & validator tests (all error/warning rules, scopes, lab, progress preservation)."""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

import pytest

from backend.db import get_connection
from backend.importer import import_courses
from tests.conftest import copy_sample_course, write_json


def _make_base_subject(courses_dir: Path, sid: str = "PHYS101", folder: str = "PHYS101_VatLy") -> Path:
    subj_dir = courses_dir / folder
    write_json(
        subj_dir / "subject.json",
        {
            "schema_version": "1.1",
            "subject_id": sid,
            "title": "Vật Lý Đại Cương",
            "color": "#3fb27f",
            "order": 2,
        },
    )
    return subj_dir


def _valid_lesson(sid: str = "PHYS101", lid: str = "L01") -> dict[str, Any]:
    return {
        "schema_version": "1.1",
        "subject_id": sid,
        "lesson_id": lid,
        "order": 1,
        "title": "Động học chất điểm",
        "summary": "Vận tốc và gia tốc",
        "questions": [
            {
                "id": "Q01",
                "type": "mcq",
                "points": 2,
                "prompt_md": "Đơn vị gia tốc là?",
                "options": [
                    {"key": "A", "text": "m/s"},
                    {"key": "B", "text": "m/s^2"},
                ],
                "answer_modes": ["choice"],
                "grading": {"correct_key": "B", "explanation": "Theo SI là m/s^2."},
            },
            {
                "id": "Q02",
                "type": "constructed",
                "points": 5,
                "prompt_md": "Chứng minh $v^2 - v_0^2 = 2as$.",
                "answer_modes": ["text", "whiteboard"],
                "grading": {
                    "reference_solution": "Khử t từ hai phương trình chuyển động.",
                    "rubric": [
                        {"criterion": "Viết đúng công thức vận tốc", "points": 2},
                        {"criterion": "Biến đổi ra kết quả đúng", "points": 3},
                    ],
                },
            },
        ],
    }


def test_import_sample_course_valid(env_paths: dict[str, Path]) -> None:
    copy_sample_course(env_paths["drive_dir"])
    res = import_courses()
    assert res["subjects"] == 1
    assert res["lessons"] == 1
    assert res["questions"] == 2
    assert res["errors"] == []
    assert res["warnings"] == []

    with get_connection() as conn:
        lesson = conn.execute("SELECT * FROM lessons WHERE subject_id='CHEM201' AND code='L01'").fetchone()
        assert lesson is not None
        assert "Cân bằng axit - bazơ" in lesson["lecture_md"]
        assert not lesson["lecture_md"].startswith("---")


def test_import_v1_0_upgrades_string_options_with_warning(env_paths: dict[str, Path]) -> None:
    subj_dir = _make_base_subject(env_paths["drive_dir"] / "courses")
    lesson = _valid_lesson()
    lesson["schema_version"] = "1.0"
    lesson["questions"][0]["options"] = ["A. m/s", "B. m/s^2"]
    write_json(subj_dir / "L01_DongHoc" / "lesson.json", lesson)

    res = import_courses()
    assert res["lessons"] == 1
    assert res["errors"] == []
    assert any("1.0" in w["message"] for w in res["warnings"])

    with get_connection() as conn:
        opts = conn.execute(
            "SELECT key, text, is_correct FROM mcq_options ORDER BY sort_order"
        ).fetchall()
        assert [(o["key"], o["text"], o["is_correct"]) for o in opts] == [
            ("A", "m/s", 0),
            ("B", "m/s^2", 1),
        ]


@pytest.mark.parametrize(
    "case_name,mutator",
    [
        (
            "rubric_sum_mismatch",
            lambda l: l["questions"][1]["grading"]["rubric"].__setitem__(0, {"criterion": "C1", "points": 1}),
        ),
        (
            "duplicate_qid",
            lambda l: l["questions"].__setitem__(1, {**l["questions"][0], "id": "Q01"}),
        ),
        (
            "bad_correct_key",
            lambda l: l["questions"][0]["grading"].__setitem__("correct_key", "Z"),
        ),
        (
            "mcq_less_than_2_options",
            lambda l: l["questions"][0].__setitem__("options", [{"key": "B", "text": "only one"}]),
        ),
        (
            "mcq_duplicate_option_key",
            lambda l: l["questions"][0].__setitem__(
                "options", [{"key": "B", "text": "one"}, {"key": "B", "text": "two"}]
            ),
        ),
        (
            "mcq_bad_answer_modes",
            lambda l: l["questions"][0].__setitem__("answer_modes", ["text"]),
        ),
        (
            "constructed_missing_reference_solution",
            lambda l: l["questions"][1]["grading"].pop("reference_solution"),
        ),
        (
            "constructed_empty_rubric",
            lambda l: l["questions"][1]["grading"].__setitem__("rubric", []),
        ),
        (
            "question_non_positive_points",
            lambda l: l["questions"][0].__setitem__("points", 0),
        ),
        (
            "rubric_non_positive_points",
            lambda l: l["questions"][1]["grading"].__setitem__(
                "rubric", [{"criterion": "C1", "points": 0}, {"criterion": "C2", "points": 5}]
            ),
        ),
        (
            "lesson_id_folder_mismatch",
            lambda l: l.__setitem__("lesson_id", "L99"),
        ),
        (
            "subject_id_mismatch",
            lambda l: l.__setitem__("subject_id", "OTHER999"),
        ),
        (
            "unknown_schema_version",
            lambda l: l.__setitem__("schema_version", "9.9"),
        ),
        (
            "missing_required_title",
            lambda l: l.pop("title"),
        ),
    ],
)
def test_importer_rejects_invalid_lesson_only(
    env_paths: dict[str, Path], case_name: str, mutator: Any
) -> None:
    subj_dir = _make_base_subject(env_paths["drive_dir"] / "courses")
    # Valid lesson L01 must still import when L02 fails.
    write_json(subj_dir / "L01_Valid" / "lesson.json", _valid_lesson(lid="L01"))

    bad = _valid_lesson(lid="L02")
    mutator(bad)
    write_json(subj_dir / "L02_Invalid" / "lesson.json", bad)

    res = import_courses()
    assert res["lessons"] == 1, f"{case_name}: expected only L01 imported"
    assert len(res["errors"]) >= 1, f"{case_name}: expected at least 1 error"

    with get_connection() as conn:
        codes = [r[0] for r in conn.execute("SELECT code FROM lessons WHERE active = 1")]
        assert codes == ["L01"]
        err_logs = conn.execute("SELECT COUNT(*) FROM sync_logs WHERE level = 'error'").fetchone()[0]
        assert err_logs >= 1


def test_importer_broken_json_isolated(env_paths: dict[str, Path]) -> None:
    subj_dir = _make_base_subject(env_paths["drive_dir"] / "courses")
    write_json(subj_dir / "L01_Valid" / "lesson.json", _valid_lesson(lid="L01"))
    bad_dir = subj_dir / "L02_Broken"
    bad_dir.mkdir(parents=True)
    (bad_dir / "lesson.json").write_text("{broken json", encoding="utf-8")

    res = import_courses()
    assert res["lessons"] == 1
    assert any("L02_Broken/lesson.json" in e["target"] for e in res["errors"])


def test_importer_warnings_still_import_lesson(env_paths: dict[str, Path]) -> None:
    subj_dir = _make_base_subject(env_paths["drive_dir"] / "courses")
    lesson = _valid_lesson(lid="L01")
    lesson["questions"][0]["background_asset"] = "missing_bg.png"
    lesson["resources"] = [
        {"type": "gdoc", "title": "Old Doc", "name": "Lecture Doc"},
        {"type": "gslides", "title": "Old Slide", "name": "Slide Deck"},
        {"type": "pdf", "title": "Missing PDF", "name": "absent.pdf"},
    ]
    write_json(subj_dir / "L01_Warn" / "lesson.json", lesson)

    res = import_courses()
    assert res["lessons"] == 1
    assert res["errors"] == []
    warn_msgs = " | ".join(w["message"] for w in res["warnings"])
    assert "background_asset" in warn_msgs
    assert "gdoc" in warn_msgs
    assert "gslides" in warn_msgs
    assert "absent.pdf" in warn_msgs


def test_importer_three_tier_scopes_and_lab_type(env_paths: dict[str, Path]) -> None:
    courses = env_paths["drive_dir"] / "courses"
    (courses / "_library").mkdir(parents=True)
    (courses / "_library" / "handbook.pdf").write_bytes(b"%PDF-1.4\n")

    subj_dir = _make_base_subject(courses)
    (subj_dir / "_library").mkdir(parents=True)
    (subj_dir / "_library" / "constants.md").write_text("# Constants", encoding="utf-8")

    l_dir = subj_dir / "L01_LabReport"
    (l_dir / "materials").mkdir(parents=True)
    (l_dir / "materials" / "guide.md").write_text("# Guide", encoding="utf-8")
    (l_dir / "lecture.md").write_text("# Lecture", encoding="utf-8")

    lab_lesson = {
        "schema_version": "1.2",
        "subject_id": "PHYS101",
        "lesson_id": "L01",
        "order": 1,
        "title": "Thí nghiệm con lắc đơn",
        "questions": [
            {
                "id": "Q01",
                "type": "lab",
                "points": 10,
                "prompt_md": "Viết báo cáo đo gia tốc trọng trường $g$.",
                "answer_modes": ["text", "whiteboard"],
                "template_md": "## 1. Mục tiêu\n\n## 2. Bảng số liệu\n\n## 3. Kết luận\n",
                "grading": {
                    "reference_solution": "Tính $g = 4\\pi^2 l / T^2$ và sai số.",
                    "rubric": [
                        {"criterion": "Bảng số liệu hợp lệ", "points": 4},
                        {"criterion": "Tính toán và sai số đúng", "points": 6},
                    ],
                },
            }
        ],
    }
    write_json(l_dir / "lesson.json", lab_lesson)

    res = import_courses()
    assert res["lessons"] == 1
    assert res["errors"] == []

    with get_connection() as conn:
        q = conn.execute("SELECT type, template_md FROM questions WHERE qid='Q01'").fetchone()
        assert q["type"] == "lab"
        assert "## 2. Bảng số liệu" in q["template_md"]

        scopes = {
            r["rel_path"]: r["scope"]
            for r in conn.execute("SELECT rel_path, scope FROM resources WHERE active = 1")
        }
        assert scopes["_library/handbook.pdf"] == "global"
        assert scopes["PHYS101_VatLy/_library/constants.md"] == "subject"
        assert scopes["PHYS101_VatLy/L01_LabReport/materials/guide.md"] == "lesson"
        assert scopes["PHYS101_VatLy/L01_LabReport/lecture.md"] == "lesson"


def test_reimport_preserves_progress_deactivates_removed_and_warns_changed_question(
    env_paths: dict[str, Path], client: Any
) -> None:
    subj_dir = _make_base_subject(env_paths["drive_dir"] / "courses")
    write_json(subj_dir / "L01_Keep" / "lesson.json", _valid_lesson(lid="L01"))
    write_json(subj_dir / "L02_Remove" / "lesson.json", _valid_lesson(lid="L02"))
    import_courses()

    # Start & submit an MCQ check / answer on L01
    att = client.post("/api/attempts", json={"lesson_key": "PHYS101::L01", "mode": "practice"}).json()
    att_id = att["id"]
    client.post(f"/api/attempts/{att_id}/answers/Q01/check", json={"choice_key": "B"})
    client.put(f"/api/attempts/{att_id}/answers/Q02", json={"text_answer": "Bài làm của tôi"})

    # Modify Q02 prompt & remove L02 folder
    updated = _valid_lesson(lid="L01")
    updated["questions"][1]["prompt_md"] = "Đề Q02 đã được cập nhật mới."
    write_json(subj_dir / "L01_Keep" / "lesson.json", updated)
    shutil.rmtree(subj_dir / "L02_Remove")

    res2 = import_courses()
    assert res2["lessons"] == 1
    assert any("đã đổi sau khi có bài làm" in w["message"] for w in res2["warnings"])

    with get_connection() as conn:
        l2_active = conn.execute("SELECT active FROM lessons WHERE code='L02'").fetchone()[0]
        assert l2_active == 0
        ans_q2 = conn.execute(
            "SELECT text_answer FROM answers WHERE attempt_id = ? AND question_id = (SELECT id FROM questions WHERE qid='Q02' AND lesson_id = (SELECT id FROM lessons WHERE code='L01'))",
            (att_id,),
        ).fetchone()
        assert ans_q2["text_answer"] == "Bài làm của tôi"
