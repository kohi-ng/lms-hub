"""Pure grading, progress computation, and Gemini JSON validation (ported from GAS Scoring.gs).

No database or filesystem dependencies.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

FENCED_JSON_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)


def _is_finite_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def round_quarter(value: float) -> float:
    """Round a non-negative clamped score to the nearest 0.25 (half-up, matching JS Math.round)."""
    if value <= 0.0:
        return 0.0
    return math.floor(value * 4.0 + 0.5) / 4.0


def grade_mcq(question: dict[str, Any], choice_key: str | None) -> dict[str, Any]:
    """Grade a single MCQ question against the student's selected key."""
    max_score = float(question["points"]) if _is_finite_number(question.get("points")) else 0.0
    grading = question.get("grading") if isinstance(question.get("grading"), dict) else {}
    correct_key = str(
        question.get("correct_key") or grading.get("correct_key") or ""
    ).strip()
    explanation_md = str(
        question.get("explanation_md")
        if question.get("explanation_md") is not None
        else grading.get("explanation", "")
    )
    normalized_choice = str(choice_key).strip() if isinstance(choice_key, str) else ""
    is_correct = bool(normalized_choice and correct_key and normalized_choice == correct_key)

    return {
        "score": max_score if is_correct else 0.0,
        "max_score": max_score,
        "is_correct": is_correct,
        "correct_key": correct_key,
        "explanation_md": explanation_md,
    }


def compute_lesson_progress(attempts: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute lesson status and best_score from attempt summaries (matches SQL v_lesson_progress)."""
    if not isinstance(attempts, list) or len(attempts) == 0:
        return {"status": "not_started", "best_score": None}

    has_completed = False
    best_score = 0.0

    for att in attempts:
        if not isinstance(att, dict):
            continue

        is_complete = False
        attempt_score = 0.0

        questions = att.get("questions")
        if isinstance(questions, list) and len(questions) > 0:
            is_complete = True
            for q_item in questions:
                if not isinstance(q_item, dict) or q_item.get("grade_status") != "graded":
                    is_complete = False
                    break
                q_score = q_item.get("score")
                if not _is_finite_number(q_score):
                    q_score = 0.0
                attempt_score += float(q_score)
        elif att.get("status") == "graded" or att.get("all_graded") is True:
            is_complete = True
            raw_total = att.get("total_score")
            attempt_score = float(raw_total) if _is_finite_number(raw_total) else 0.0

        if is_complete:
            if not has_completed or attempt_score > best_score:
                best_score = attempt_score
            has_completed = True

    return {
        "status": "completed" if has_completed else "in_progress",
        "best_score": round(best_score, 2) if has_completed else None,
    }


def compute_subject_stats(lessons: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute subject-level stats from active lessons (matches SQL v_subject_stats)."""
    if not isinstance(lessons, list) or len(lessons) == 0:
        return {"total_lessons": 0, "completed_lessons": 0, "avg_score_pct": 0.0}

    total_lessons = 0
    completed_lessons = 0
    pct_sum = 0.0

    for lesson in lessons:
        if not isinstance(lesson, dict):
            continue
        active = lesson.get("active", 1)
        if active is False or active == 0 or str(active).lower() == "false":
            continue
        total_lessons += 1

        if lesson.get("status") == "completed":
            completed_lessons += 1
            best = float(lesson["best_score"]) if _is_finite_number(lesson.get("best_score")) else 0.0
            max_sc = float(lesson["max_score"]) if _is_finite_number(lesson.get("max_score")) else 0.0
            if max_sc > 0:
                pct_sum += (best / max_sc) * 100.0

    avg_pct = round(pct_sum / completed_lessons, 2) if completed_lessons > 0 else 0.0
    return {
        "total_lessons": total_lessons,
        "completed_lessons": completed_lessons,
        "avg_score_pct": avg_pct,
    }


def extract_json(raw_text: Any) -> dict[str, Any]:
    """Extract the first ```json (or ```) fenced block, or slice first '{' to last '}'."""
    if not isinstance(raw_text, str) or not raw_text.strip():
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": "Nội dung dán vào đang trống. Hãy dán khối JSON kết quả từ Gemini.",
        }

    candidate = ""
    fenced_match = FENCED_JSON_RE.search(raw_text)
    if fenced_match and fenced_match.group(1) and fenced_match.group(1).strip():
        candidate = fenced_match.group(1).strip()
    else:
        first_brace = raw_text.find("{")
        last_brace = raw_text.rfind("}")
        if first_brace != -1 and last_brace > first_brace:
            candidate = raw_text[first_brace : last_brace + 1].strip()

    if not candidate:
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": "Không tìm thấy khối JSON hợp lệ trong nội dung đã dán.",
        }

    try:
        parsed = json.loads(candidate)
    except json.JSONDecodeError as exc:
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": f"JSON không đúng cú pháp: {exc.msg} (dòng {exc.lineno}, cột {exc.colno}).",
        }

    if not isinstance(parsed, dict):
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": "JSON kết quả phải là một đối tượng (object).",
        }

    return {"ok": True, "value": parsed}


def _parse_numeric_score(raw_val: Any) -> float:
    if isinstance(raw_val, bool) or raw_val is None:
        return 0.0
    if isinstance(raw_val, (int, float)):
        return float(raw_val) if math.isfinite(raw_val) else 0.0
    if isinstance(raw_val, str):
        try:
            parsed = float(raw_val.strip())
            return parsed if math.isfinite(parsed) else 0.0
        except ValueError:
            return 0.0
    return 0.0


def validate_and_normalize_review(
    raw_text: str,
    lesson: dict[str, Any],
    attempt_no: int,
) -> dict[str, Any]:
    """Validate and normalize Gemini grading JSON against DB/lesson rubric (anti-cheat)."""
    extracted = extract_json(raw_text)
    if not extracted["ok"]:
        return {
            "ok": False,
            "code": extracted.get("code", "IMPORT_INVALID"),
            "message": extracted["message"],
            "accepted": [],
            "rejected": [],
        }

    payload = extracted["value"]
    subject_id = str(lesson.get("subject_id") or "").strip()
    lesson_code = str(lesson.get("code") or lesson.get("lesson_id") or "").strip()
    expected_lesson_key = f"{subject_id}::{lesson_code}" if subject_id and lesson_code else ""
    expected_attempt = int(attempt_no)

    received_key = str(payload.get("lesson_key") or "").strip()
    if received_key != expected_lesson_key:
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": f'lesson_key không khớp (cần "{expected_lesson_key}", nhận "{received_key}").',
            "accepted": [],
            "rejected": [],
        }

    raw_attempt = payload.get("attempt_no")
    parsed_attempt: int | None = None
    if isinstance(raw_attempt, int) and not isinstance(raw_attempt, bool):
        parsed_attempt = raw_attempt
    elif isinstance(raw_attempt, float) and math.isfinite(raw_attempt) and raw_attempt.is_integer():
        parsed_attempt = int(raw_attempt)
    elif isinstance(raw_attempt, str) and raw_attempt.strip().isdigit():
        parsed_attempt = int(raw_attempt.strip())

    if parsed_attempt != expected_attempt:
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": f"attempt_no không khớp (cần {expected_attempt}, nhận {raw_attempt!r}).",
            "accepted": [],
            "rejected": [],
        }

    results = payload.get("results")
    if not isinstance(results, list) or len(results) == 0:
        return {
            "ok": False,
            "code": "IMPORT_INVALID",
            "message": "Thiếu mảng results[] hoặc results[] đang rỗng trong JSON kết quả.",
            "accepted": [],
            "rejected": [],
        }

    question_map: dict[str, dict[str, Any]] = {}
    for q in lesson.get("questions") or []:
        if not isinstance(q, dict):
            continue
        qid = str(q.get("qid") or q.get("id") or "").strip()
        if qid:
            question_map[qid] = q

    accepted_by_qid: dict[str, dict[str, Any]] = {}
    accepted_order: list[str] = []
    rejected: list[dict[str, Any]] = []

    for entry in results:
        if not isinstance(entry, dict) or not str(entry.get("question_id") or "").strip():
            rejected.append(
                {
                    "question_id": None,
                    "reason": "Một mục trong results[] thiếu question_id.",
                }
            )
            continue

        qid = str(entry["question_id"]).strip()
        question = question_map.get(qid)
        if question is None:
            rejected.append(
                {
                    "question_id": qid,
                    "reason": f"Câu {qid}: không tồn tại trong bài học.",
                }
            )
            continue

        q_type = question.get("type")
        if q_type not in ("constructed", "lab"):
            rejected.append(
                {
                    "question_id": qid,
                    "reason": f"Câu {qid}: không phải câu tự luận/thực hành (constructed/lab).",
                }
            )
            continue

        rubric = question.get("rubric")
        if rubric is None and isinstance(question.get("grading"), dict):
            rubric = question["grading"].get("rubric")
        if not isinstance(rubric, list):
            rubric = []

        breakdown = entry.get("criteria_breakdown")
        if not isinstance(breakdown, list) or len(breakdown) != len(rubric):
            received_len = len(breakdown) if isinstance(breakdown, list) else 0
            diff = received_len - len(rubric)
            diff_label = f"thừa {diff}" if diff > 0 else f"thiếu {-diff}"
            rejected.append(
                {
                    "question_id": qid,
                    "reason": (
                        f"Câu {qid}: {diff_label} tiêu chí "
                        f"(cần {len(rubric)}, nhận {received_len})."
                    ),
                }
            )
            continue

        normalized_criteria: list[dict[str, Any]] = []
        total_score = 0.0
        for idx, rubric_item in enumerate(rubric):
            model_item = breakdown[idx] if isinstance(breakdown[idx], dict) else {}
            max_criterion = float(rubric_item.get("points") or 0.0)
            raw_score = _parse_numeric_score(model_item.get("score"))
            clamped = min(max(raw_score, 0.0), max_criterion)
            rounded = round_quarter(clamped)
            total_score += rounded

            normalized_criteria.append(
                {
                    "sort_order": idx + 1,
                    "criterion": str(rubric_item.get("criterion") or ""),
                    "score": rounded,
                    "max_score": max_criterion,
                    "comment": str(model_item.get("comment")) if isinstance(model_item.get("comment"), str) else "",
                }
            )

        total_score = round(total_score, 2)
        max_score = float(question.get("points") or 0.0)

        if qid not in accepted_by_qid:
            accepted_order.append(qid)
        accepted_by_qid[qid] = {
            "question_id": qid,
            "ocr_transcript": str(entry.get("ocr_transcript")) if isinstance(entry.get("ocr_transcript"), str) else "",
            "criteria_breakdown": normalized_criteria,
            "overall_feedback": str(entry.get("overall_feedback")) if isinstance(entry.get("overall_feedback"), str) else "",
            "next_hint": str(entry.get("next_hint")) if isinstance(entry.get("next_hint"), str) else "",
            "total_score": total_score,
            "max_score": max_score,
        }

    accepted = [accepted_by_qid[qid] for qid in accepted_order]
    return {
        "ok": True,
        "lesson_key": expected_lesson_key,
        "attempt_no": expected_attempt,
        "accepted": accepted,
        "rejected": rejected,
    }
