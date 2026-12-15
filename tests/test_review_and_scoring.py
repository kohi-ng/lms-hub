"""Group 6: Gemini JSON review import, anti-cheat scoring, partial/idempotent/manual grading, views & scan."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.db import get_connection
from backend.grading import compute_lesson_progress, compute_subject_stats, round_quarter
from backend.importer import import_courses
from tests.conftest import write_json


def _seed_two_constructed_lesson(drive_dir: Path) -> None:
    courses = drive_dir / "courses"
    write_json(
        courses / "CHEM201_HoaPhanTich" / "subject.json",
        {"schema_version": "1.1", "subject_id": "CHEM201", "title": "Hóa Phân Tích", "order": 1},
    )
    write_json(
        courses / "CHEM201_HoaPhanTich" / "L01_CanBang" / "lesson.json",
        {
            "schema_version": "1.1",
            "subject_id": "CHEM201",
            "lesson_id": "L01",
            "order": 1,
            "title": "Cân bằng dung dịch",
            "questions": [
                {
                    "id": "Q01",
                    "type": "mcq",
                    "points": 2,
                    "prompt_md": "pH = ?",
                    "options": [{"key": "A", "text": "1"}, {"key": "B", "text": "2.87"}],
                    "answer_modes": ["choice"],
                    "grading": {"correct_key": "B", "explanation": "pH 2.87"},
                },
                {
                    "id": "Q02",
                    "type": "constructed",
                    "points": 8,
                    "prompt_md": "Tính pH NaH2PO4",
                    "answer_modes": ["text"],
                    "grading": {
                        "reference_solution": "4.66",
                        "rubric": [
                            {"criterion": "Chọn mức không và ĐKP", "points": 3},
                            {"criterion": "Biện luận gần đúng", "points": 2},
                            {"criterion": "Kết quả cuối đúng", "points": 3},
                        ],
                    },
                },
                {
                    "id": "Q03",
                    "type": "lab",
                    "points": 5,
                    "prompt_md": "Báo cáo chuẩn độ",
                    "answer_modes": ["text"],
                    "grading": {
                        "reference_solution": "Chuẩn độ chuẩn",
                        "rubric": [
                            {"criterion": "Số liệu thực nghiệm", "points": 2},
                            {"criterion": "Tính toán nồng độ", "points": 3},
                        ],
                    },
                },
            ],
        },
    )
    assert import_courses()["errors"] == []


def test_round_quarter_half_up() -> None:
    assert round_quarter(0.0) == 0.0
    assert round_quarter(0.125) == 0.25
    assert round_quarter(1.625) == 1.75
    assert round_quarter(2.37) == 2.25
    assert round_quarter(2.38) == 2.5


def test_review_import_validation_anti_cheat_partial_and_idempotent(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    _seed_two_constructed_lesson(env_paths["drive_dir"])

    att = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "exam"}).json()
    att_id = att["id"]
    client.put(f"/api/attempts/{att_id}/answers/Q01", json={"choice_key": "B"})
    client.put(f"/api/attempts/{att_id}/answers/Q02", json={"text_answer": "ĐKP..."})
    client.put(f"/api/attempts/{att_id}/answers/Q03", json={"text_answer": "Lab..."})
    sub = client.post(f"/api/attempts/{att_id}/submit").json()
    assert sub["status"] == "awaiting_review"
    assert sub["mcq_score"] == 2.0

    # 1. Broken JSON -> 400 IMPORT_INVALID
    r_bad = client.post(f"/api/attempts/{att_id}/review", json={"mode": "json", "raw_text": "```json\n{bad}\n```"})
    assert r_bad.status_code == 400
    assert r_bad.json()["error"]["code"] == "IMPORT_INVALID"

    # 2. Wrong lesson_key -> 400 IMPORT_INVALID
    r_key = client.post(
        f"/api/attempts/{att_id}/review",
        json={"mode": "json", "raw_text": json.dumps({"lesson_key": "WRONG::L01", "attempt_no": 1, "results": [{}]})},
    )
    assert r_key.status_code == 400
    assert r_key.json()["error"]["code"] == "IMPORT_INVALID"

    # 3. Wrong attempt_no -> 400 IMPORT_INVALID
    r_no = client.post(
        f"/api/attempts/{att_id}/review",
        json={"mode": "json", "raw_text": json.dumps({"lesson_key": "CHEM201::L01", "attempt_no": 9, "results": [{}]})},
    )
    assert r_no.status_code == 400
    assert r_no.json()["error"]["code"] == "IMPORT_INVALID"

    # 4. Mixed chat text + fenced JSON:
    #    - Q02 valid with forged criterion name, score > max (99 -> 3.0), negative (-5 -> 0.0), non-numeric ("abc" -> 0.0) or 1.625 -> 1.75, forged total_score=999
    #    - Q03 missing 1 criterion -> rejected, while Q02 is accepted (partial import!)
    chatter_payload = {
        "schema_version": "1.0",
        "lesson_key": "CHEM201::L01",
        "attempt_no": 1,
        "results": [
            {
                "question_id": "Q02",
                "ocr_transcript": "Bài viết tay đọc được",
                "total_score": 999,
                "criteria_breakdown": [
                    {"criterion": "HACKED NAME", "score": 99, "max_score": 100, "comment": "Tốt"},
                    {"criterion": "HACKED 2", "score": -2, "max_score": 2, "comment": "Thiếu"},
                    {"criterion": "HACKED 3", "score": 1.625, "max_score": 3, "comment": "Gần đúng"},
                ],
                "overall_feedback": "Khá tốt",
                "next_hint": "Kiểm tra lại gần đúng",
            },
            {
                "question_id": "Q03",
                "criteria_breakdown": [{"criterion": "Only one", "score": 2, "max_score": 2, "comment": ""}],
            },
        ],
    }
    raw_chat = f"Chào bạn, dưới đây là kết quả chấm:\n```json\n{json.dumps(chatter_payload, ensure_ascii=False)}\n```\nChúc học tốt!"
    r_part = client.post(f"/api/attempts/{att_id}/review", json={"mode": "json", "raw_text": raw_chat})
    assert r_part.status_code == 200
    part = r_part.json()
    assert part["status"] == "awaiting_review"
    assert part["awaiting"] == ["Q03"]
    assert len(part["accepted"]) == 1
    assert len(part["rejected"]) == 1
    assert part["rejected"][0]["question_id"] == "Q03"
    assert "thiếu 1 tiêu chí" in part["rejected"][0]["reason"]

    # Anti-cheat assertions on Q02
    q02 = part["accepted"][0]
    assert q02["total_score"] == 4.75  # 3.0 + 0.0 + 1.75 (forged 999 ignored!)
    assert q02["criteria_breakdown"][0]["criterion"] == "Chọn mức không và ĐKP"
    assert q02["criteria_breakdown"][0]["max_score"] == 3.0
    assert q02["criteria_breakdown"][0]["score"] == 3.0
    assert q02["criteria_breakdown"][1]["score"] == 0.0
    assert q02["criteria_breakdown"][2]["score"] == 1.75

    # Re-importing same Q02 must be idempotent (never duplicate answer_criteria)
    r_dup = client.post(f"/api/attempts/{att_id}/review", json={"mode": "json", "raw_text": raw_chat})
    assert r_dup.status_code == 200
    with get_connection() as conn:
        crit_cnt = conn.execute(
            """
            SELECT COUNT(*) FROM answer_criteria ac
            JOIN answers a ON a.id = ac.answer_id
            JOIN questions q ON q.id = a.question_id
            WHERE a.attempt_id = ? AND q.qid = 'Q02'
            """,
            (att_id,),
        ).fetchone()[0]
        assert crit_cnt == 3

    # 5. Complete Q03 (with non-numeric score -> 0 and valid score -> 2.5) -> finalizes attempt!
    q03_payload = {
        "schema_version": "1.0",
        "lesson_key": "CHEM201::L01",
        "attempt_no": 1,
        "results": [
            {
                "question_id": "Q03",
                "criteria_breakdown": [
                    {"criterion": "C1", "score": "not-a-number", "max_score": 2, "comment": "Thiếu số"},
                    {"criterion": "C2", "score": 2.5, "max_score": 3, "comment": "Tính tốt"},
                ],
                "overall_feedback": "Ổn",
                "next_hint": "Ghi rõ đơn vị",
            }
        ],
    }
    r_done = client.post(
        f"/api/attempts/{att_id}/review",
        json={"mode": "json", "raw_text": json.dumps(q03_payload)},
    )
    assert r_done.status_code == 200
    done = r_done.json()
    assert done["status"] == "graded"
    assert done["total_score"] == 9.25  # 2.0 (Q01) + 4.75 (Q02) + 2.5 (Q03)
    assert done["max_score"] == 15.0
    assert done["review_path"] is not None
    assert (env_paths["drive_dir"] / done["review_path"]).is_file()

    # Cross-check SQL views against pure Python compute_* functions
    with get_connection() as conn:
        lp = dict(conn.execute("SELECT * FROM v_lesson_progress").fetchone())
        st = dict(conn.execute("SELECT * FROM v_subject_stats WHERE subject_id='CHEM201'").fetchone())

    py_lp = compute_lesson_progress([{"status": "graded", "total_score": 9.25}])
    assert lp["status"] == py_lp["status"] == "completed"
    assert lp["best_score"] == py_lp["best_score"] == 9.25

    py_st = compute_subject_stats([{"active": 1, "status": "completed", "best_score": 9.25, "max_score": 15.0}])
    assert st["total_lessons"] == py_st["total_lessons"] == 1
    assert st["completed_lessons"] == py_st["completed_lessons"] == 1
    assert st["avg_score_pct"] == py_st["avg_score_pct"] == round(9.25 / 15.0 * 100, 2)


def test_manual_review_mode_and_reviews_dir_scan(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    _seed_two_constructed_lesson(env_paths["drive_dir"])

    # Attempt 1: manual fallback grading
    att1 = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "exam"}).json()
    client.put(f"/api/attempts/{att1['id']}/answers/Q01", json={"choice_key": "B"})
    client.post(f"/api/attempts/{att1['id']}/submit")

    r_man = client.post(
        f"/api/attempts/{att1['id']}/review",
        json={
            "mode": "manual",
            "raw_text": "Nhận xét tổng quát từ Gemini",
            "manual": [
                {"qid": "Q02", "score": 99.0, "feedback": "Điểm bị kẹp về 8"},
                {"qid": "Q03", "score": -3.0, "feedback": "Điểm bị kẹp về 0"},
            ],
        },
    )
    assert r_man.status_code == 200
    man = r_man.json()
    assert man["status"] == "graded"
    assert man["total_score"] == 10.0  # 2.0 + 8.0 + 0.0

    # Attempt 2: scan from reviews/CHEM201/*.review.json -> rename to *.imported.json
    att2 = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "exam"}).json()
    assert att2["attempt_no"] == 2
    client.put(f"/api/attempts/{att2['id']}/answers/Q01", json={"choice_key": "B"})
    client.post(f"/api/attempts/{att2['id']}/submit")

    drop_file = env_paths["drive_dir"] / "reviews" / "CHEM201" / "L01_attempt02.review.json"
    write_json(
        drop_file,
        {
            "schema_version": "1.0",
            "lesson_key": "CHEM201::L01",
            "attempt_no": 2,
            "results": [
                {
                    "question_id": "Q02",
                    "criteria_breakdown": [
                        {"criterion": "C1", "score": 3, "max_score": 3, "comment": "Ok"},
                        {"criterion": "C2", "score": 2, "max_score": 2, "comment": "Ok"},
                        {"criterion": "C3", "score": 3, "max_score": 3, "comment": "Ok"},
                    ],
                    "overall_feedback": "Tuyệt vời",
                    "next_hint": "",
                },
                {
                    "question_id": "Q03",
                    "criteria_breakdown": [
                        {"criterion": "C1", "score": 2, "max_score": 2, "comment": "Ok"},
                        {"criterion": "C2", "score": 3, "max_score": 3, "comment": "Ok"},
                    ],
                    "overall_feedback": "Đủ điểm",
                    "next_hint": "",
                },
            ],
        },
    )

    scan1 = client.post("/api/sync/reviews").json()
    assert scan1["imported"] == 1
    assert not drop_file.exists()
    assert drop_file.with_name("L01_attempt02.imported.json").is_file()

    # Best score updated from 10.0 to 15.0!
    hist = client.get("/api/lessons/CHEM201/L01/history").json()
    assert hist["progress"]["best_score"] == 15.0

    # Second scan is idempotent (does not re-import)
    scan2 = client.post("/api/sync/reviews").json()
    assert scan2["imported"] == 0
