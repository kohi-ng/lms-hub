"""Core business services for lms-hub (attempts, grading, export, reviews, library)."""

from __future__ import annotations

import json
import math
import shutil
from pathlib import Path
from typing import Any, BinaryIO

from backend.config import get_settings
from backend.db import begin_immediate, get_connection, utc_now_iso
from backend.errors import ApiError
from backend.export import (
    attachments_dir_rel_path,
    build_export_rel_path,
    build_short_prompt,
    now_in_tz,
    render_grading_packet,
    sanitize_slug,
    write_file_atomic,
    write_review_json,
)
from backend.files import MAX_ATTACHMENTS_PER_ANSWER, read_and_validate_image_stream
from backend.grading import extract_json, grade_mcq, validate_and_normalize_review
from backend.schemas import (
    ActiveAttemptRef,
    LessonProgressSummary,
    ManualGradeItem,
    StudentLessonResponse,
    StudentOption,
    StudentQuestion,
    StudentResource,
)
from backend.toc import count_toc_items, parse_toc_json_field


def _file_url(rel_path: str) -> str:
    return f"api/files/{rel_path.lstrip('/')}"


def _parse_lesson_key(lesson_key: str) -> tuple[str, str]:
    parts = [p.strip() for p in lesson_key.split("::")]
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise ApiError(
            "INVALID_INPUT",
            f'lesson_key không hợp lệ ("{lesson_key}"). Định dạng đúng là SUBJECT::LESSON (ví dụ CHEM201::L01).',
            status_code=400,
        )
    return parts[0], parts[1]


def _load_lesson_full(conn: Any, lesson_id: int) -> dict[str, Any]:
    """Load internal lesson + active questions + MCQ options + rubric (SERVER-ONLY)."""
    lesson_row = conn.execute(
        """
        SELECT l.*, s.title AS subject_title
        FROM lessons l
        JOIN subjects s ON s.id = l.subject_id
        WHERE l.id = ?
        """,
        (lesson_id,),
    ).fetchone()
    if lesson_row is None:
        raise ApiError("NOT_FOUND", "Không tìm thấy bài học.", status_code=404)

    q_rows = conn.execute(
        """
        SELECT * FROM questions
        WHERE lesson_id = ? AND active = 1
        ORDER BY sort_order ASC, id ASC
        """,
        (lesson_id,),
    ).fetchall()

    questions: list[dict[str, Any]] = []
    for q in q_rows:
        q_dict = dict(q)
        try:
            q_dict["answer_modes"] = json.loads(q_dict["answer_modes"] or "[]")
        except json.JSONDecodeError:
            q_dict["answer_modes"] = []

        opts = conn.execute(
            """
            SELECT key, text, is_correct, sort_order
            FROM mcq_options
            WHERE question_id = ?
            ORDER BY sort_order ASC, key ASC
            """,
            (q["id"],),
        ).fetchall()
        q_dict["options"] = [dict(o) for o in opts]
        correct_opt = next((o["key"] for o in opts if int(o["is_correct"]) == 1), "")
        q_dict["correct_key"] = correct_opt

        rubric_rows = conn.execute(
            """
            SELECT id, sort_order, criterion, points
            FROM rubric_criteria
            WHERE question_id = ?
            ORDER BY sort_order ASC, id ASC
            """,
            (q["id"],),
        ).fetchall()
        q_dict["rubric"] = [dict(r) for r in rubric_rows]
        questions.append(q_dict)

    lesson_dict = dict(lesson_row)
    lesson_dict["lesson_key"] = f"{lesson_dict['subject_id']}::{lesson_dict['code']}"
    lesson_dict["questions"] = questions
    return lesson_dict


def get_continue_attempt() -> dict[str, Any] | None:
    """Return the most recent in_progress or awaiting_review attempt across active lessons."""
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT
              a.id AS attempt_id,
              a.attempt_no,
              a.mode,
              a.status,
              a.started_at,
              a.submitted_at,
              l.id AS lesson_id,
              l.subject_id,
              l.code AS lesson_code,
              l.title AS lesson_title,
              s.title AS subject_title,
              s.color AS subject_color,
              (SELECT COUNT(*) FROM answers ans WHERE ans.attempt_id = a.id) AS total_questions,
              (SELECT COUNT(*) FROM answers ans WHERE ans.attempt_id = a.id AND ans.grade_status != 'unanswered') AS answered_count
            FROM attempts a
            JOIN lessons l ON l.id = a.lesson_id AND l.active = 1
            JOIN subjects s ON s.id = l.subject_id AND s.active = 1
            WHERE a.status IN ('in_progress', 'awaiting_review')
            ORDER BY COALESCE(a.submitted_at, a.started_at) DESC, a.id DESC
            LIMIT 1
            """
        ).fetchone()
    if row is None:
        return None
    item = dict(row)
    item["lesson_key"] = f"{item['subject_id']}::{item['lesson_code']}"
    return item


def get_subject_detail(subject_id: str) -> dict[str, Any]:
    with get_connection() as conn:
        subj_row = conn.execute(
            """
            SELECT
              s.id, s.title, s.description, s.color, s.sort_order, s.active,
              COALESCE(st.total_lessons, 0) AS total_lessons,
              COALESCE(st.completed_lessons, 0) AS completed_lessons,
              COALESCE(st.avg_score_pct, 0.0) AS avg_score_pct
            FROM subjects s
            LEFT JOIN v_subject_stats st ON st.subject_id = s.id
            WHERE UPPER(s.id) = UPPER(?)
            """,
            (subject_id,),
        ).fetchone()
        if subj_row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy môn học '{subject_id}'.", status_code=404)

        subj = dict(subj_row)
        subj["code"] = subj["id"]
        subj["name"] = subj["title"]
        actual_sid = subj["id"]

        lesson_rows = conn.execute(
            """
            SELECT
              l.id, l.subject_id, l.code, l.title, l.summary, l.sort_order,
              COALESCE(lp.status, 'not_started') AS progress_status,
              lp.best_score,
              COALESCE(lp.max_score, 0.0) AS max_score,
              COALESCE(lp.attempts_count, 0) AS attempts_count,
              lp.last_attempt_at,
              (SELECT COUNT(*) FROM questions q WHERE q.lesson_id = l.id AND q.active = 1) AS questions_count
            FROM lessons l
            LEFT JOIN v_lesson_progress lp ON lp.lesson_id = l.id
            WHERE l.subject_id = ? AND l.active = 1
            ORDER BY l.sort_order ASC, l.code ASC
            """,
            (actual_sid,),
        ).fetchall()

        lessons: list[dict[str, Any]] = []
        for lr in lesson_rows:
            latest_att = conn.execute(
                """
                SELECT id, attempt_no, status, mode, total_score, max_score
                FROM attempts
                WHERE lesson_id = ?
                ORDER BY attempt_no DESC
                LIMIT 1
                """,
                (lr["id"],),
            ).fetchone()
            display_status = lr["progress_status"]
            if latest_att is not None and latest_att["status"] == "awaiting_review" and display_status != "completed":
                display_status = "awaiting_review"

            lessons.append(
                {
                    "id": lr["id"],
                    "subject_id": lr["subject_id"],
                    "code": lr["code"],
                    "lesson_key": f"{lr['subject_id']}::{lr['code']}",
                    "title": lr["title"],
                    "summary": lr["summary"],
                    "sort_order": lr["sort_order"],
                    "questions_count": lr["questions_count"],
                    "display_status": display_status,
                    "progress": {
                        "status": lr["progress_status"],
                        "best_score": lr["best_score"],
                        "max_score": lr["max_score"],
                        "attempts_count": lr["attempts_count"],
                        "last_attempt_at": lr["last_attempt_at"],
                    },
                    "latest_attempt": dict(latest_att) if latest_att else None,
                }
            )

        global_res = conn.execute(
            """
            SELECT id, scope, kind, COALESCE(NULLIF(TRIM(display_title), ''), title) AS title,
                   display_title, origin, size_bytes, file_mtime, rel_path, is_default,
                   toc_json, toc_rel_path
            FROM resources
            WHERE active = 1 AND trashed_at IS NULL AND scope = 'global'
            ORDER BY title ASC
            """
        ).fetchall()
        subject_res = conn.execute(
            """
            SELECT id, scope, kind, COALESCE(NULLIF(TRIM(display_title), ''), title) AS title,
                   display_title, origin, size_bytes, file_mtime, rel_path, is_default,
                   toc_json, toc_rel_path
            FROM resources
            WHERE active = 1 AND trashed_at IS NULL AND scope = 'subject' AND subject_id = ?
            ORDER BY title ASC
            """,
            (actual_sid,),
        ).fetchall()

    def _fmt_res(rows: list[Any]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for r in rows:
            parsed_toc = parse_toc_json_field(r["toc_json"])
            out.append(
                {
                    "id": r["id"],
                    "scope": r["scope"],
                    "kind": r["kind"],
                    "title": r["title"],
                    "rel_path": r["rel_path"],
                    "url": _file_url(r["rel_path"]),
                    "is_default": bool(r["is_default"]),
                    "has_toc": parsed_toc is not None,
                    "toc_items_count": count_toc_items(parsed_toc),
                    "toc_rel_path": r["toc_rel_path"],
                }
            )
        return out

    return {
        "subject": subj,
        "lessons": lessons,
        "library": {
            "global": _fmt_res(global_res),
            "subject": _fmt_res(subject_res),
        },
    }


def get_student_lesson(subject_id: str, code: str) -> StudentLessonResponse:
    """Return strictly whitelisted student-safe lesson payload (anti-leak)."""
    with get_connection() as conn:
        lesson_row = conn.execute(
            """
            SELECT l.id, l.subject_id, l.code, l.title, l.summary, l.sort_order,
                   l.lecture_md, l.lecture_toc_json, l.lecture_toc_rel_path,
                   l.source_dir, s.title AS subject_title
            FROM lessons l
            JOIN subjects s ON s.id = l.subject_id
            WHERE UPPER(l.subject_id) = UPPER(?) AND UPPER(l.code) = UPPER(?) AND l.active = 1
            """,
            (subject_id, code),
        ).fetchone()
        if lesson_row is None:
            raise ApiError(
                "NOT_FOUND",
                f"Không tìm thấy bài học '{subject_id}::{code}'.",
                status_code=404,
            )

        lesson_id = int(lesson_row["id"])
        source_dir = lesson_row["source_dir"] or ""

        # Load questions using explicit student-safe column whitelist ONLY.
        q_rows = conn.execute(
            """
            SELECT id, qid, type, points, prompt_md, answer_modes, background_asset, template_md
            FROM questions
            WHERE lesson_id = ? AND active = 1
            ORDER BY sort_order ASC, id ASC
            """,
            (lesson_id,),
        ).fetchall()

        student_questions: list[StudentQuestion] = []
        for q in q_rows:
            opt_rows = conn.execute(
                """
                SELECT key, text
                FROM mcq_options
                WHERE question_id = ?
                ORDER BY sort_order ASC, key ASC
                """,
                (q["id"],),
            ).fetchall()
            try:
                modes = json.loads(q["answer_modes"] or "[]")
            except json.JSONDecodeError:
                modes = []

            bg_asset = q["background_asset"]
            bg_url = None
            if bg_asset and source_dir:
                bg_url = _file_url(f"{source_dir}/assets/{bg_asset}")

            student_questions.append(
                StudentQuestion(
                    qid=q["qid"],
                    type=q["type"],
                    points=float(q["points"]),
                    prompt_md=q["prompt_md"],
                    options=[StudentOption(key=o["key"], text=o["text"]) for o in opt_rows],
                    answer_modes=[str(m) for m in modes],
                    template_md=q["template_md"],
                    background_asset=bg_asset,
                    background_asset_url=bg_url,
                )
            )

        res_rows = conn.execute(
            """
            SELECT id, scope, kind, COALESCE(NULLIF(TRIM(display_title), ''), title) AS title,
                   rel_path, is_default, toc_json
            FROM resources
            WHERE active = 1 AND trashed_at IS NULL AND (
              (scope = 'lesson' AND lesson_id = ?)
              OR (scope = 'subject' AND subject_id = ?)
              OR scope = 'global'
            )
            ORDER BY
              CASE scope WHEN 'lesson' THEN 1 WHEN 'subject' THEN 2 ELSE 3 END,
              is_default DESC, title ASC
            """,
            (lesson_id, lesson_row["subject_id"]),
        ).fetchall()

        resources: list[StudentResource] = []
        for r in res_rows:
            parsed_toc = parse_toc_json_field(r["toc_json"])
            resources.append(
                StudentResource(
                    id=r["id"],
                    scope=r["scope"],
                    kind=r["kind"],
                    title=r["title"],
                    rel_path=r["rel_path"],
                    url=_file_url(r["rel_path"]),
                    is_default=bool(r["is_default"]),
                    has_toc=parsed_toc is not None,
                    toc_items_count=count_toc_items(parsed_toc),
                )
            )

        prog_row = conn.execute(
            "SELECT * FROM v_lesson_progress WHERE lesson_id = ?",
            (lesson_id,),
        ).fetchone()
        progress = LessonProgressSummary(
            status=prog_row["status"] if prog_row else "not_started",
            best_score=prog_row["best_score"] if prog_row else None,
            max_score=float(prog_row["max_score"]) if prog_row and prog_row["max_score"] is not None else 0.0,
            attempts_count=int(prog_row["attempts_count"]) if prog_row else 0,
            last_attempt_at=prog_row["last_attempt_at"] if prog_row else None,
        )

        active_att_row = conn.execute(
            """
            SELECT id, attempt_no, status, mode
            FROM attempts
            WHERE lesson_id = ? AND status IN ('in_progress', 'awaiting_review')
            ORDER BY CASE WHEN status = 'in_progress' THEN 0 ELSE 1 END, attempt_no DESC
            LIMIT 1
            """,
            (lesson_id,),
        ).fetchone()
        active_attempt = (
            ActiveAttemptRef(
                id=active_att_row["id"],
                attempt_no=active_att_row["attempt_no"],
                status=active_att_row["status"],
                mode=active_att_row["mode"],
            )
            if active_att_row
            else None
        )

    return StudentLessonResponse(
        lesson_key=f"{lesson_row['subject_id']}::{lesson_row['code']}",
        subject_id=lesson_row["subject_id"],
        subject_title=lesson_row["subject_title"],
        code=lesson_row["code"],
        title=lesson_row["title"],
        summary=lesson_row["summary"] or "",
        sort_order=int(lesson_row["sort_order"] or 0),
        lecture_md=lesson_row["lecture_md"],
        lecture_toc=parse_toc_json_field(lesson_row["lecture_toc_json"]),
        lecture_toc_rel_path=lesson_row["lecture_toc_rel_path"],
        resources=resources,
        questions=student_questions,
        progress=progress,
        active_attempt=active_attempt,
    )


def _serialize_attempt(conn: Any, attempt_id: int) -> dict[str, Any]:
    att_row = conn.execute(
        """
        SELECT a.*, l.subject_id, l.code AS lesson_code, l.title AS lesson_title, s.title AS subject_title
        FROM attempts a
        JOIN lessons l ON l.id = a.lesson_id
        JOIN subjects s ON s.id = l.subject_id
        WHERE a.id = ?
        """,
        (attempt_id,),
    ).fetchone()
    if att_row is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)

    att = dict(att_row)
    att["lesson_key"] = f"{att['subject_id']}::{att['lesson_code']}"

    latest_export = conn.execute(
        """
        SELECT id, rel_path, status, error, created_at
        FROM exports
        WHERE attempt_id = ?
        ORDER BY id DESC
        LIMIT 1
        """,
        (attempt_id,),
    ).fetchone()
    att["latest_export"] = dict(latest_export) if latest_export else None

    ans_rows = conn.execute(
        """
        SELECT
          ans.*,
          q.qid, q.type AS question_type, q.points AS question_points,
          q.sort_order AS question_sort_order, q.explanation_md
        FROM answers ans
        JOIN questions q ON q.id = ans.question_id
        WHERE ans.attempt_id = ?
        ORDER BY q.sort_order ASC, q.id ASC
        """,
        (attempt_id,),
    ).fetchall()

    answers_out: list[dict[str, Any]] = []
    for ar in ans_rows:
        att_files = conn.execute(
            """
            SELECT id, filename, mime, rel_path, size_bytes, created_at, source, page_no
            FROM attachments
            WHERE answer_id = ?
            ORDER BY CASE source WHEN 'board' THEN 0 ELSE 1 END, COALESCE(page_no, 0) ASC, id ASC
            """,
            (ar["id"],),
        ).fetchall()
        attachments_list = [
            {
                "id": f["id"],
                "filename": f["filename"],
                "mime": f["mime"],
                "rel_path": f["rel_path"],
                "url": _file_url(f["rel_path"]),
                "size_bytes": f["size_bytes"],
                "created_at": f["created_at"],
                "source": f["source"] or "upload",
                "page_no": f["page_no"],
            }
            for f in att_files
        ]

        board_row = conn.execute(
            "SELECT rev, images_rev, pages, items_count, updated_at FROM boards WHERE answer_id = ?",
            (ar["id"],),
        ).fetchone()
        board_meta = (
            {
                "rev": int(board_row["rev"]),
                "images_rev": int(board_row["images_rev"]),
                "pages": int(board_row["pages"]),
                "items_count": int(board_row["items_count"]),
                "updated_at": board_row["updated_at"],
            }
            if board_row is not None
            else None
        )

        entry: dict[str, Any] = {
            "id": ar["id"],
            "qid": ar["qid"],
            "type": ar["question_type"],
            "points": float(ar["question_points"]),
            "choice_key": ar["choice_key"],
            "text_answer": ar["text_answer"] or "",
            "grade_status": ar["grade_status"],
            "score": ar["score"],
            "max_score": ar["max_score"] if ar["max_score"] is not None else float(ar["question_points"]),
            "graded_at": ar["graded_at"],
            "attachments": attachments_list,
            "board": board_meta,
        }

        # Reveal grading info ONLY when permitted (never leak during exam or unchecked practice!).
        can_reveal_mcq = (
            ar["question_type"] == "mcq"
            and (
                att["status"] in ("awaiting_review", "graded")
                or (att["mode"] == "practice" and ar["grade_status"] == "graded")
            )
        )
        if can_reveal_mcq:
            c_row = conn.execute(
                "SELECT key FROM mcq_options WHERE question_id = ? AND is_correct = 1 LIMIT 1",
                (ar["question_id"],),
            ).fetchone()
            correct_key = c_row["key"] if c_row else ""
            entry["correct_key"] = correct_key
            entry["is_correct"] = bool(ar["choice_key"] and ar["choice_key"] == correct_key)
            entry["explanation_md"] = ar["explanation_md"] or ""

        if ar["question_type"] in ("constructed", "lab") and ar["grade_status"] == "graded":
            crit_rows = conn.execute(
                """
                SELECT sort_order, criterion, score, max_score, comment
                FROM answer_criteria
                WHERE answer_id = ?
                ORDER BY sort_order ASC
                """,
                (ar["id"],),
            ).fetchall()
            entry["ocr_transcript"] = ar["ocr_transcript"] or ""
            entry["overall_feedback"] = ar["overall_feedback"] or ""
            entry["next_hint"] = ar["next_hint"] or ""
            entry["criteria"] = [dict(c) for c in crit_rows]

        answers_out.append(entry)

    att["answers"] = answers_out
    return att


def create_or_resume_attempt(
    *,
    lesson_key: str,
    mode: str = "practice",
    time_limit_sec: int | None = None,
    force_new: bool = False,
) -> dict[str, Any]:
    subject_id, lesson_code = _parse_lesson_key(lesson_key)
    now = utc_now_iso()

    with begin_immediate() as conn:
        lesson_row = conn.execute(
            """
            SELECT id, subject_id, code
            FROM lessons
            WHERE UPPER(subject_id) = UPPER(?) AND UPPER(code) = UPPER(?) AND active = 1
            """,
            (subject_id, lesson_code),
        ).fetchone()
        if lesson_row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy bài học '{lesson_key}'.", status_code=404)

        lesson_id = int(lesson_row["id"])

        if not force_new:
            existing = conn.execute(
                """
                SELECT id FROM attempts
                WHERE lesson_id = ? AND status = 'in_progress'
                ORDER BY attempt_no DESC
                LIMIT 1
                """,
                (lesson_id,),
            ).fetchone()
            if existing is not None:
                payload = _serialize_attempt(conn, int(existing["id"]))
                payload["resumed"] = True
                return payload

        q_rows = conn.execute(
            "SELECT id, points, template_md, type FROM questions WHERE lesson_id = ? AND active = 1 ORDER BY sort_order ASC, id ASC",
            (lesson_id,),
        ).fetchall()
        max_score = round(sum(float(q["points"]) for q in q_rows), 2)

        next_no = conn.execute(
            "SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM attempts WHERE lesson_id = ?",
            (lesson_id,),
        ).fetchone()[0]

        cur = conn.execute(
            """
            INSERT INTO attempts (lesson_id, attempt_no, mode, status, time_limit_sec, elapsed_sec, started_at, max_score)
            VALUES (?, ?, ?, 'in_progress', ?, 0, ?, ?)
            """,
            (lesson_id, int(next_no), mode, time_limit_sec, now, max_score),
        )
        attempt_id = int(cur.lastrowid)

        for q in q_rows:
            conn.execute(
                """
                INSERT INTO answers (attempt_id, question_id, choice_key, text_answer, grade_status, max_score)
                VALUES (?, ?, NULL, '', 'unanswered', ?)
                """,
                (attempt_id, int(q["id"]), float(q["points"])),
            )

        payload = _serialize_attempt(conn, attempt_id)
        payload["resumed"] = False
        return payload


def get_attempt_detail(attempt_id: int) -> dict[str, Any]:
    with get_connection() as conn:
        return _serialize_attempt(conn, attempt_id)


def _get_attempt_and_answer(conn: Any, attempt_id: int, qid: str) -> tuple[Any, Any]:
    att = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
    if att is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)

    ans = conn.execute(
        """
        SELECT ans.*, q.qid, q.type AS question_type, q.points AS question_points,
               q.explanation_md
        FROM answers ans
        JOIN questions q ON q.id = ans.question_id
        WHERE ans.attempt_id = ? AND q.qid = ?
        """,
        (attempt_id, qid),
    ).fetchone()
    if ans is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy câu '{qid}' trong lượt làm #{attempt_id}.", status_code=404)
    return att, ans


def save_answer(
    *,
    attempt_id: int,
    qid: str,
    choice_key: str | None = None,
    text_answer: str | None = None,
    elapsed_sec: int | None = None,
) -> dict[str, Any]:
    with begin_immediate() as conn:
        att, ans = _get_attempt_and_answer(conn, attempt_id, qid)
        if att["status"] != "in_progress":
            raise ApiError(
                "CONFLICT",
                "Lượt làm đã nộp nên không thể sửa bài làm. Hãy tạo lượt làm mới nếu muốn làm lại.",
                status_code=409,
            )

        new_choice = ans["choice_key"]
        new_text = ans["text_answer"] or ""
        reset_mcq_grade = False

        if choice_key is not None:
            cleaned_choice = choice_key.strip() if choice_key else None
            if ans["question_type"] == "mcq" and cleaned_choice:
                valid_opt = conn.execute(
                    "SELECT 1 FROM mcq_options WHERE question_id = ? AND key = ?",
                    (ans["question_id"], cleaned_choice),
                ).fetchone()
                if valid_opt is None:
                    raise ApiError(
                        "INVALID_INPUT",
                        f"Phương án '{cleaned_choice}' không tồn tại ở câu {qid}.",
                        status_code=400,
                    )
            if cleaned_choice != new_choice:
                reset_mcq_grade = True
            new_choice = cleaned_choice

        if text_answer is not None:
            new_text = text_answer

        att_count = conn.execute(
            "SELECT COUNT(*) FROM attachments WHERE answer_id = ?",
            (ans["id"],),
        ).fetchone()[0]
        board_row = conn.execute(
            "SELECT items_count FROM boards WHERE answer_id = ?",
            (ans["id"],),
        ).fetchone()
        has_board = board_row is not None and int(board_row["items_count"]) > 0
        has_content = bool((new_choice and new_choice.strip()) or new_text.strip() or att_count > 0 or has_board)

        new_status = ans["grade_status"]
        new_score = ans["score"]
        new_graded_at = ans["graded_at"]
        if reset_mcq_grade or new_status in ("unanswered", "answered"):
            new_status = "answered" if has_content else "unanswered"
            if reset_mcq_grade:
                new_score = None
                new_graded_at = None

        conn.execute(
            """
            UPDATE answers
            SET choice_key = ?, text_answer = ?, grade_status = ?, score = ?, graded_at = ?
            WHERE id = ?
            """,
            (new_choice, new_text, new_status, new_score, new_graded_at, ans["id"]),
        )

        if elapsed_sec is not None:
            conn.execute(
                "UPDATE attempts SET elapsed_sec = ? WHERE id = ?",
                (max(0, int(elapsed_sec)), attempt_id),
            )

        return {
            "attempt_id": attempt_id,
            "qid": qid,
            "choice_key": new_choice,
            "text_answer": new_text,
            "grade_status": new_status,
            "elapsed_sec": int(elapsed_sec) if elapsed_sec is not None else int(att["elapsed_sec"] or 0),
        }


def check_mcq_answer(
    *,
    attempt_id: int,
    qid: str,
    choice_key: str | None = None,
) -> dict[str, Any]:
    now = utc_now_iso()
    with begin_immediate() as conn:
        att, ans = _get_attempt_and_answer(conn, attempt_id, qid)
        if att["status"] != "in_progress":
            raise ApiError("CONFLICT", "Lượt làm đã nộp nên không thể kiểm tra từng câu.", status_code=409)
        if att["mode"] != "practice":
            raise ApiError(
                "INVALID_INPUT",
                "Chế độ exam không cho phép kiểm tra đáp án trước khi nộp bài.",
                status_code=400,
            )
        if ans["question_type"] != "mcq":
            raise ApiError(
                "INVALID_INPUT",
                f"Câu {qid} không phải câu trắc nghiệm (mcq).",
                status_code=400,
            )

        selected = choice_key.strip() if isinstance(choice_key, str) and choice_key.strip() else ans["choice_key"]
        if not selected:
            raise ApiError("INVALID_INPUT", f"Bạn chưa chọn phương án cho câu {qid}.", status_code=400)

        valid_opt = conn.execute(
            "SELECT 1 FROM mcq_options WHERE question_id = ? AND key = ?",
            (ans["question_id"], selected),
        ).fetchone()
        if valid_opt is None:
            raise ApiError("INVALID_INPUT", f"Phương án '{selected}' không hợp lệ cho câu {qid}.", status_code=400)

        correct_row = conn.execute(
            "SELECT key FROM mcq_options WHERE question_id = ? AND is_correct = 1 LIMIT 1",
            (ans["question_id"],),
        ).fetchone()
        correct_key = correct_row["key"] if correct_row else ""

        graded = grade_mcq(
            {
                "points": float(ans["question_points"]),
                "correct_key": correct_key,
                "explanation_md": ans["explanation_md"] or "",
            },
            selected,
        )

        conn.execute(
            """
            UPDATE answers
            SET choice_key = ?, grade_status = 'graded', score = ?, max_score = ?, graded_at = ?
            WHERE id = ?
            """,
            (selected, graded["score"], graded["max_score"], now, ans["id"]),
        )

        return {
            "attempt_id": attempt_id,
            "qid": qid,
            "choice_key": selected,
            "is_correct": graded["is_correct"],
            "score": graded["score"],
            "max_score": graded["max_score"],
            "correct_key": graded["correct_key"],
            "explanation_md": graded["explanation_md"],
        }


def upload_attachment(
    *,
    attempt_id: int,
    qid: str,
    file_stream: BinaryIO,
) -> dict[str, Any]:
    settings = get_settings()
    data, mime, ext = read_and_validate_image_stream(file_stream)
    now = utc_now_iso()

    with begin_immediate() as conn:
        att, ans = _get_attempt_and_answer(conn, attempt_id, qid)
        if att["status"] != "in_progress":
            raise ApiError(
                "CONFLICT",
                "Lượt làm đã nộp nên không thể tải thêm ảnh đính kèm.",
                status_code=409,
            )
        if ans["question_type"] == "mcq":
            raise ApiError(
                "INVALID_INPUT",
                f"Câu {qid} là trắc nghiệm nên không hỗ trợ đính kèm ảnh.",
                status_code=400,
            )

        existing_rows = conn.execute(
            "SELECT filename FROM attachments WHERE answer_id = ? AND source = 'upload' ORDER BY id ASC",
            (ans["id"],),
        ).fetchall()
        if len(existing_rows) >= MAX_ATTACHMENTS_PER_ANSWER:
            raise ApiError(
                "INVALID_INPUT",
                f"Mỗi câu tối đa {MAX_ATTACHMENTS_PER_ANSWER} ảnh đính kèm. Hãy xóa bớt ảnh cũ nếu muốn tải thêm.",
                status_code=400,
            )

        lesson_row = conn.execute(
            "SELECT subject_id FROM lessons WHERE id = ?",
            (att["lesson_id"],),
        ).fetchone()
        safe_subject = sanitize_slug(lesson_row["subject_id"], max_len=32, fallback="SUBJECT")

        existing_names = {r["filename"] for r in existing_rows}
        page_idx = 1
        safe_qid = sanitize_slug(qid, max_len=24, fallback="Q")
        while f"{safe_qid}_p{page_idx}{ext}" in existing_names:
            page_idx += 1
        stored_name = f"{safe_qid}_p{page_idx}{ext}"

        if att["export_path"]:
            folder_rel = attachments_dir_rel_path(att["export_path"])
        else:
            folder_rel = f"submissions/{safe_subject}/draft_attempt_{attempt_id}"
        rel_path = f"{folder_rel}/{stored_name}"
        abs_path = settings.drive_dir / rel_path

        try:
            abs_path.parent.mkdir(parents=True, exist_ok=True)
            abs_path.write_bytes(data)
        except OSError as exc:
            raise ApiError(
                "INTERNAL",
                f"Không ghi được ảnh vào thư mục Drive ({exc}). Vui lòng kiểm tra mount /app/drive_data.",
                status_code=500,
            ) from exc

        cur = conn.execute(
            """
            INSERT INTO attachments (answer_id, filename, mime, rel_path, size_bytes, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (ans["id"], stored_name, mime, rel_path, len(data), now),
        )
        attachment_id = int(cur.lastrowid)

        if ans["grade_status"] == "unanswered":
            conn.execute(
                "UPDATE answers SET grade_status = 'answered' WHERE id = ?",
                (ans["id"],),
            )

        return {
            "id": attachment_id,
            "filename": stored_name,
            "mime": mime,
            "rel_path": rel_path,
            "url": _file_url(rel_path),
            "size_bytes": len(data),
            "created_at": now,
        }


def delete_attachment(attachment_id: int) -> dict[str, Any]:
    settings = get_settings()
    with begin_immediate() as conn:
        row = conn.execute(
            """
            SELECT att_f.*, ans.attempt_id, a.status AS attempt_status
            FROM attachments att_f
            JOIN answers ans ON ans.id = att_f.answer_id
            JOIN attempts a ON a.id = ans.attempt_id
            WHERE att_f.id = ?
            """,
            (attachment_id,),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tệp đính kèm #{attachment_id}.", status_code=404)
        if row["attempt_status"] != "in_progress":
            raise ApiError(
                "CONFLICT",
                "Chỉ được xóa ảnh đính kèm khi lượt làm đang thực hiện (in_progress).",
                status_code=409,
            )

        rel_path = row["rel_path"]
        conn.execute("DELETE FROM attachments WHERE id = ?", (attachment_id,))

    # Best-effort delete from disk after DB commit.
    try:
        file_path = settings.drive_dir / rel_path
        if file_path.is_file():
            file_path.unlink()
    except OSError:
        pass

    return {"deleted": True, "id": attachment_id}


def _collect_package_data(conn: Any, attempt_id: int) -> dict[str, Any]:
    att = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
    if att is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)

    lesson = _load_lesson_full(conn, int(att["lesson_id"]))
    ans_rows = conn.execute(
        """
        SELECT ans.*, q.qid
        FROM answers ans
        JOIN questions q ON q.id = ans.question_id
        WHERE ans.attempt_id = ?
        """,
        (attempt_id,),
    ).fetchall()
    answers_by_qid = {r["qid"]: dict(r) for r in ans_rows}

    attachments_by_qid: dict[str, list[dict[str, Any]]] = {}
    all_attachment_names: list[str] = []
    stale_board_qids: set[str] = set()
    boards_to_export: list[tuple[str, str]] = []
    for r in ans_rows:
        files = conn.execute(
            """
            SELECT id, filename, mime, rel_path, size_bytes, source, page_no
            FROM attachments
            WHERE answer_id = ?
            ORDER BY CASE source WHEN 'board' THEN 0 ELSE 1 END, COALESCE(page_no, 0) ASC, id ASC
            """,
            (r["id"],),
        ).fetchall()
        if files:
            attachments_by_qid[r["qid"]] = [dict(f) for f in files]
            all_attachment_names.extend(f["filename"] for f in files)
        b_row = conn.execute(
            "SELECT doc_json, rev, images_rev, items_count FROM boards WHERE answer_id = ?",
            (r["id"],),
        ).fetchone()
        if b_row is not None:
            boards_to_export.append((r["qid"], b_row["doc_json"]))
            if int(b_row["items_count"]) > 0 and int(b_row["images_rev"]) < int(b_row["rev"]):
                stale_board_qids.add(r["qid"])

    awaiting_questions = [
        q
        for q in lesson["questions"]
        if q["type"] in ("constructed", "lab")
        and (answers_by_qid.get(q["qid"], {}).get("grade_status") in ("awaiting_review", "answered", "unanswered", "graded"))
    ]
    strictly_awaiting = [
        q
        for q in awaiting_questions
        if answers_by_qid.get(q["qid"], {}).get("grade_status") == "awaiting_review"
    ]
    target_questions = strictly_awaiting if strictly_awaiting else awaiting_questions

    content = render_grading_packet(
        lesson_key=lesson["lesson_key"],
        attempt_no=int(att["attempt_no"]),
        awaiting_questions=target_questions,
        answers_by_qid=answers_by_qid,
        attachments_by_qid=attachments_by_qid,
        stale_board_qids=stale_board_qids,
    )

    rel_path = att["export_path"] or build_export_rel_path(
        lesson["subject_id"],
        lesson["code"],
        lesson["title"],
    )
    filename = Path(rel_path).name
    prompt_text = build_short_prompt(
        lesson_key=lesson["lesson_key"],
        attempt_no=int(att["attempt_no"]),
        filename=filename,
        awaiting_qids=[q["qid"] for q in target_questions],
        attachment_filenames=all_attachment_names,
    )

    return {
        "attempt": dict(att),
        "lesson": lesson,
        "rel_path": rel_path,
        "filename": filename,
        "content": content,
        "prompt_text": prompt_text,
        "awaiting_qids": [q["qid"] for q in target_questions],
        "stale_board_qids": sorted(stale_board_qids),
        "boards_to_export": boards_to_export,
        "attachments": [
            {**f, "url": _file_url(f["rel_path"])}
            for files in attachments_by_qid.values()
            for f in files
        ],
    }


def _relocate_draft_attachments(conn: Any, attempt_id: int, export_rel_path: str, drive_dir: Path) -> None:
    """Move any draft_attempt_<id>/ attachments into <export_stem>_attachments/."""
    target_dir_rel = attachments_dir_rel_path(export_rel_path)
    target_dir_abs = drive_dir / target_dir_rel
    rows = conn.execute(
        """
        SELECT att_f.id, att_f.filename, att_f.rel_path
        FROM attachments att_f
        JOIN answers ans ON ans.id = att_f.answer_id
        WHERE ans.attempt_id = ?
        """,
        (attempt_id,),
    ).fetchall()
    if not rows:
        return

    draft_dirs_to_clean: set[Path] = set()
    for r in rows:
        old_rel = r["rel_path"]
        new_rel = f"{target_dir_rel}/{r['filename']}"
        if old_rel == new_rel:
            continue
        old_abs = drive_dir / old_rel
        new_abs = target_dir_abs / r["filename"]
        if old_abs.is_file():
            target_dir_abs.mkdir(parents=True, exist_ok=True)
            shutil.move(str(old_abs), str(new_abs))
            draft_dirs_to_clean.add(old_abs.parent)
            conn.execute("UPDATE attachments SET rel_path = ? WHERE id = ?", (new_rel, r["id"]))

    for d in draft_dirs_to_clean:
        try:
            if d.is_dir() and not any(d.iterdir()):
                d.rmdir()
        except OSError:
            pass


def _perform_export_write(attempt_id: int, export_rel_path: str) -> dict[str, Any]:
    """Relocate draft attachments, render packet, write atomically, and log to exports table."""
    settings = get_settings()
    now = utc_now_iso()

    try:
        with begin_immediate() as conn:
            _relocate_draft_attachments(conn, attempt_id, export_rel_path, settings.drive_dir)
            pkg = _collect_package_data(conn, attempt_id)
        # Write .pnote files for questions that have a Writeboard into *_attachments/
        att_dir_rel = attachments_dir_rel_path(export_rel_path)
        for qid, doc_json in pkg.get("boards_to_export") or []:
            safe_qid = sanitize_slug(qid, max_len=24, fallback="Q")
            pnote_abs = settings.drive_dir / att_dir_rel / f"{safe_qid}_board.pnote"
            write_file_atomic(pnote_abs, doc_json)
        target_abs = settings.drive_dir / export_rel_path
        write_file_atomic(target_abs, pkg["content"])
        with begin_immediate() as conn:
            conn.execute(
                "INSERT INTO exports (attempt_id, rel_path, status, error, created_at) VALUES (?, ?, 'ok', NULL, ?)",
                (attempt_id, export_rel_path, now),
            )
        return {
            "path": export_rel_path,
            "status": "ok",
            "error": None,
            "prompt_text": pkg["prompt_text"],
        }
    except Exception as exc:
        err_msg = str(exc)
        with begin_immediate() as conn:
            conn.execute(
                "INSERT INTO exports (attempt_id, rel_path, status, error, created_at) VALUES (?, ?, 'failed', ?, ?)",
                (attempt_id, export_rel_path, err_msg, now),
            )
            pkg = _collect_package_data(conn, attempt_id)
        return {
            "path": export_rel_path,
            "status": "failed",
            "error": err_msg,
            "prompt_text": pkg["prompt_text"],
        }


def submit_attempt(attempt_id: int, elapsed_sec: int | None = None) -> dict[str, Any]:
    settings = get_settings()
    now_utc = utc_now_iso()
    submit_dt_tz = now_in_tz()

    with begin_immediate() as conn:
        att = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
        if att is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)
        if att["status"] == "graded":
            raise ApiError(
                "CONFLICT",
                "Lượt làm này đã hoàn tất chấm điểm. Hãy tạo lượt làm mới nếu muốn làm lại.",
                status_code=409,
            )

        lesson = _load_lesson_full(conn, int(att["lesson_id"]))
        q_by_id = {q["id"]: q for q in lesson["questions"]}

        ans_rows = conn.execute(
            "SELECT * FROM answers WHERE attempt_id = ? ORDER BY id ASC",
            (attempt_id,),
        ).fetchall()

        mcq_score = 0.0
        mcq_max = 0.0
        total_max = 0.0
        awaiting_qids: list[str] = []
        mcq_results: list[dict[str, Any]] = []

        for ar in ans_rows:
            q = q_by_id.get(ar["question_id"])
            if q is None:
                continue
            q_pts = float(q["points"])
            total_max += q_pts
            if q["type"] == "mcq":
                graded = grade_mcq(q, ar["choice_key"])
                mcq_score += graded["score"]
                mcq_max += graded["max_score"]
                conn.execute(
                    """
                    UPDATE answers
                    SET grade_status = 'graded', score = ?, max_score = ?, graded_at = ?
                    WHERE id = ?
                    """,
                    (graded["score"], graded["max_score"], now_utc, ar["id"]),
                )
                mcq_results.append(
                    {
                        "qid": q["qid"],
                        "choice_key": ar["choice_key"],
                        "is_correct": graded["is_correct"],
                        "score": graded["score"],
                        "max_score": graded["max_score"],
                        "correct_key": graded["correct_key"],
                        "explanation_md": graded["explanation_md"],
                    }
                )
            else:
                if ar["grade_status"] != "graded":
                    conn.execute(
                        "UPDATE answers SET grade_status = 'awaiting_review', max_score = ? WHERE id = ?",
                        (q_pts, ar["id"]),
                    )
                    awaiting_qids.append(q["qid"])

        mcq_score = round(mcq_score, 2)
        mcq_max = round(mcq_max, 2)
        total_max = round(total_max, 2)
        submitted_at = att["submitted_at"] or now_utc
        new_elapsed = int(elapsed_sec) if elapsed_sec is not None else int(att["elapsed_sec"] or 0)

        need_export = len(awaiting_qids) > 0 or settings.export_mcq_only
        export_path = att["export_path"]
        if need_export and not export_path:
            export_path = build_export_rel_path(
                lesson["subject_id"],
                lesson["code"],
                lesson["title"],
                timestamp=submit_dt_tz,
            )

        if len(awaiting_qids) == 0:
            # All questions are MCQ (or already graded): finalize immediately.
            total_score = round(
                sum(
                    float(r["score"] or 0.0)
                    for r in conn.execute(
                        "SELECT score FROM answers WHERE attempt_id = ?", (attempt_id,)
                    ).fetchall()
                ),
                2,
            )
            conn.execute(
                """
                UPDATE attempts
                SET status = 'graded', submitted_at = ?, graded_at = ?,
                    total_score = ?, max_score = ?, elapsed_sec = ?, export_path = ?
                WHERE id = ?
                """,
                (submitted_at, now_utc, total_score, total_max, new_elapsed, export_path, attempt_id),
            )
            final_status = "graded"
        else:
            total_score = None
            conn.execute(
                """
                UPDATE attempts
                SET status = 'awaiting_review', submitted_at = ?,
                    max_score = ?, elapsed_sec = ?, export_path = ?
                WHERE id = ?
                """,
                (submitted_at, total_max, new_elapsed, export_path, attempt_id),
            )
            final_status = "awaiting_review"

        attempt_no = int(att["attempt_no"])
        stale_rows = conn.execute(
            """
            SELECT q.qid
            FROM boards b
            JOIN answers ans ON ans.id = b.answer_id
            JOIN questions q ON q.id = ans.question_id
            WHERE ans.attempt_id = ? AND b.items_count > 0 AND b.images_rev < b.rev
            ORDER BY q.sort_order ASC
            """,
            (attempt_id,),
        ).fetchall()
        submit_warnings = [f"board_images_stale:{r['qid']}" for r in stale_rows]

    # Export outside the DB write lock so filesystem latency never blocks SQLite.
    if need_export and export_path:
        export_res = _perform_export_write(attempt_id, export_path)
        export_info = {
            "path": export_res["path"],
            "status": export_res["status"],
            "error": export_res["error"],
        }
        prompt_text = export_res["prompt_text"]
    else:
        export_info = {"path": None, "status": "skipped", "error": None}
        prompt_text = ""

    return {
        "attempt_id": attempt_id,
        "attempt_no": attempt_no,
        "status": final_status,
        "mcq_score": mcq_score,
        "mcq_max_score": mcq_max,
        "total_score": total_score,
        "max_score": total_max,
        "awaiting": awaiting_qids,
        "warnings": submit_warnings,
        "export": export_info,
        "prompt_text": prompt_text,
        "mcq_results": mcq_results,
    }


def get_attempt_package(attempt_id: int) -> dict[str, Any]:
    with get_connection() as conn:
        pkg = _collect_package_data(conn, attempt_id)
    return {
        "rel_path": pkg["rel_path"],
        "filename": pkg["filename"],
        "prompt_text": pkg["prompt_text"],
        "content": pkg["content"],
        "attachments": pkg["attachments"],
    }


def retry_export(attempt_id: int) -> dict[str, Any]:
    with begin_immediate() as conn:
        att = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
        if att is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)
        if att["status"] == "in_progress":
            raise ApiError(
                "CONFLICT",
                "Lượt làm chưa được nộp nên chưa có gói bài nộp để xuất.",
                status_code=409,
            )
        export_path = att["export_path"]
        if not export_path:
            lesson = _load_lesson_full(conn, int(att["lesson_id"]))
            export_path = build_export_rel_path(
                lesson["subject_id"],
                lesson["code"],
                lesson["title"],
                timestamp=now_in_tz(),
            )
            conn.execute("UPDATE attempts SET export_path = ? WHERE id = ?", (export_path, attempt_id))

    res = _perform_export_write(attempt_id, export_path)
    return {
        "attempt_id": attempt_id,
        "export": {
            "path": res["path"],
            "status": res["status"],
            "error": res["error"],
        },
        "prompt_text": res["prompt_text"],
    }


def import_review(
    *,
    attempt_id: int,
    mode: str = "json",
    raw_text: str = "",
    manual: list[ManualGradeItem] | None = None,
    source: str = "paste",
    existing_review_path: str | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    now = utc_now_iso()

    with begin_immediate() as conn:
        att = conn.execute("SELECT * FROM attempts WHERE id = ?", (attempt_id,)).fetchone()
        if att is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)
        if att["status"] == "in_progress":
            raise ApiError(
                "CONFLICT",
                "Lượt làm chưa được nộp. Vui lòng nộp bài trước khi nhập kết quả chấm.",
                status_code=409,
            )

        lesson = _load_lesson_full(conn, int(att["lesson_id"]))
        q_by_qid = {q["qid"]: q for q in lesson["questions"]}
        ans_rows = conn.execute(
            """
            SELECT ans.*, q.qid, q.type AS question_type, q.points AS question_points
            FROM answers ans
            JOIN questions q ON q.id = ans.question_id
            WHERE ans.attempt_id = ?
            """,
            (attempt_id,),
        ).fetchall()
        ans_by_qid = {r["qid"]: dict(r) for r in ans_rows}

        accepted: list[dict[str, Any]] = []
        rejected: list[dict[str, Any]] = []

        if mode == "json":
            review_source = source if source in ("paste", "drive_file") else "paste"
            validation = validate_and_normalize_review(raw_text, lesson, int(att["attempt_no"]))
            if not validation["ok"]:
                raise ApiError(
                    validation.get("code", "IMPORT_INVALID"),
                    validation["message"],
                    status_code=400,
                )
            accepted = validation["accepted"]
            rejected = validation["rejected"]

            for item in accepted:
                qid = item["question_id"]
                ans = ans_by_qid.get(qid)
                if ans is None:
                    rejected.append({"question_id": qid, "reason": f"Câu {qid} không có trong lượt làm này."})
                    continue

                conn.execute(
                    """
                    UPDATE answers
                    SET grade_status = 'graded',
                        score = ?,
                        max_score = ?,
                        ocr_transcript = ?,
                        overall_feedback = ?,
                        next_hint = ?,
                        graded_at = ?
                    WHERE id = ?
                    """,
                    (
                        item["total_score"],
                        item["max_score"],
                        item["ocr_transcript"],
                        item["overall_feedback"],
                        item["next_hint"],
                        now,
                        ans["id"],
                    ),
                )
                # Idempotent overwrite of answer_criteria
                conn.execute("DELETE FROM answer_criteria WHERE answer_id = ?", (ans["id"],))
                for crit in item["criteria_breakdown"]:
                    conn.execute(
                        """
                        INSERT INTO answer_criteria (answer_id, sort_order, criterion, score, max_score, comment)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            ans["id"],
                            int(crit["sort_order"]),
                            crit["criterion"],
                            float(crit["score"]),
                            float(crit["max_score"]),
                            crit["comment"],
                        ),
                    )

        elif mode == "manual":
            review_source = "manual"
            if not manual:
                raise ApiError(
                    "INVALID_INPUT",
                    "Chế độ nhập tay cần danh sách điểm từng câu (manual[]).",
                    status_code=400,
                )

            for m_item in manual:
                qid = m_item.qid.strip()
                q = q_by_qid.get(qid)
                ans = ans_by_qid.get(qid)
                if q is None or ans is None:
                    rejected.append({"question_id": qid, "reason": f"Câu {qid}: không tồn tại trong bài học."})
                    continue
                if q["type"] not in ("constructed", "lab"):
                    rejected.append(
                        {"question_id": qid, "reason": f"Câu {qid}: không phải câu tự luận/thực hành."}
                    )
                    continue

                max_pts = float(q["points"])
                raw_sc = float(m_item.score) if math.isfinite(m_item.score) else 0.0
                clamped = round(min(max(raw_sc, 0.0), max_pts), 2)
                feedback_txt = m_item.feedback.strip() if m_item.feedback else raw_text.strip()

                conn.execute(
                    """
                    UPDATE answers
                    SET grade_status = 'graded',
                        score = ?,
                        max_score = ?,
                        overall_feedback = ?,
                        graded_at = ?
                    WHERE id = ?
                    """,
                    (clamped, max_pts, feedback_txt, now, ans["id"]),
                )
                # Manual mode has no criteria breakdown.
                conn.execute("DELETE FROM answer_criteria WHERE answer_id = ?", (ans["id"],))

                accepted.append(
                    {
                        "question_id": qid,
                        "ocr_transcript": "",
                        "criteria_breakdown": [],
                        "overall_feedback": feedback_txt,
                        "next_hint": "",
                        "total_score": clamped,
                        "max_score": max_pts,
                    }
                )
        else:
            raise ApiError("INVALID_INPUT", f"Chế độ review không hỗ trợ: {mode}", status_code=400)

        # Recompute attempt status and totals
        refreshed = conn.execute(
            """
            SELECT ans.grade_status, ans.score, ans.max_score, q.qid, q.points
            FROM answers ans
            JOIN questions q ON q.id = ans.question_id
            WHERE ans.attempt_id = ?
            """,
            (attempt_id,),
        ).fetchall()

        awaiting_remaining = [r["qid"] for r in refreshed if r["grade_status"] != "graded"]
        total_max = round(sum(float(r["max_score"] or r["points"] or 0.0) for r in refreshed), 2)

        if len(awaiting_remaining) == 0 and len(refreshed) > 0:
            total_score = round(sum(float(r["score"] or 0.0) for r in refreshed), 2)
            new_status = "graded"
            conn.execute(
                """
                UPDATE attempts
                SET status = 'graded', total_score = ?, max_score = ?, graded_at = ?
                WHERE id = ?
                """,
                (total_score, total_max, now, attempt_id),
            )
        else:
            total_score = None
            new_status = "awaiting_review"
            conn.execute(
                "UPDATE attempts SET status = 'awaiting_review', max_score = ? WHERE id = ?",
                (total_max, attempt_id),
            )

        review_cur = conn.execute(
            """
            INSERT INTO reviews (attempt_id, source, raw_text, accepted_json, rejected_json, review_path, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                attempt_id,
                review_source,
                raw_text or "",
                json.dumps(accepted, ensure_ascii=False),
                json.dumps(rejected, ensure_ascii=False),
                existing_review_path,
                now,
            ),
        )
        review_id = int(review_cur.lastrowid)
        subject_id = lesson["subject_id"]
        lesson_code = lesson["code"]
        lesson_key = lesson["lesson_key"]
        attempt_no = int(att["attempt_no"])
        export_rel_path = att["export_path"]

    # Best-effort write normalized review file into reviews/<MaMon>/<stem>.review.json
    written_review_path = existing_review_path
    if source != "drive_file" and accepted:
        review_file_payload = {
            "schema_version": "1.0",
            "lesson_key": lesson_key,
            "attempt_no": attempt_no,
            "mode": mode,
            "imported_at": now,
            "status": new_status,
            "total_score": total_score,
            "max_score": total_max,
            "results": accepted,
        }
        try:
            written_review_path = write_review_json(
                settings.drive_dir,
                subject_id=subject_id,
                export_rel_path=export_rel_path,
                lesson_code=lesson_code,
                attempt_no=attempt_no,
                payload=review_file_payload,
            )
            with begin_immediate() as conn:
                conn.execute(
                    "UPDATE reviews SET review_path = ? WHERE id = ?",
                    (written_review_path, review_id),
                )
        except OSError:
            pass

    return {
        "attempt_id": attempt_id,
        "status": new_status,
        "accepted": accepted,
        "rejected": rejected,
        "awaiting": awaiting_remaining,
        "total_score": total_score,
        "max_score": total_max,
        "review_path": written_review_path,
    }


def scan_reviews_dir() -> dict[str, Any]:
    """Scan <drive_dir>/reviews/<MaMon>/*.review.json not yet imported, import and rename to *.imported.json."""
    settings = get_settings()
    reviews_root = settings.drive_dir / "reviews"

    scanned = 0
    imported = 0
    skipped = 0
    errors: list[dict[str, str]] = []
    results: list[dict[str, Any]] = []

    if not reviews_root.is_dir():
        return {
            "scanned": 0,
            "imported": 0,
            "skipped": 0,
            "errors": [],
            "results": [],
        }

    candidates = sorted(
        p
        for p in reviews_root.rglob("*.review.json")
        if p.is_file() and not p.name.startswith(".") and not p.name.endswith(".imported.json")
    )

    for file_path in candidates:
        scanned += 1
        rel_path = file_path.relative_to(settings.drive_dir).as_posix()
        try:
            with get_connection() as conn:
                already = conn.execute(
                    "SELECT 1 FROM reviews WHERE review_path = ? LIMIT 1",
                    (rel_path,),
                ).fetchone()
            if already is not None:
                skipped += 1
                continue

            raw_text = file_path.read_text(encoding="utf-8")
            extracted = extract_json(raw_text)
            if not extracted["ok"]:
                raise ApiError("IMPORT_INVALID", extracted["message"], status_code=400)

            payload = extracted["value"]
            lesson_key = str(payload.get("lesson_key") or "").strip()
            subject_id, lesson_code = _parse_lesson_key(lesson_key)
            raw_att = payload.get("attempt_no")
            if isinstance(raw_att, bool) or not isinstance(raw_att, (int, float)):
                raise ApiError("IMPORT_INVALID", f"attempt_no không hợp lệ trong {rel_path}.", status_code=400)
            attempt_no = int(raw_att)

            with get_connection() as conn:
                att_row = conn.execute(
                    """
                    SELECT a.id
                    FROM attempts a
                    JOIN lessons l ON l.id = a.lesson_id
                    WHERE UPPER(l.subject_id) = UPPER(?) AND UPPER(l.code) = UPPER(?) AND a.attempt_no = ?
                    """,
                    (subject_id, lesson_code, attempt_no),
                ).fetchone()
            if att_row is None:
                raise ApiError(
                    "NOT_FOUND",
                    f"Không tìm thấy lượt làm {lesson_key} lượt {attempt_no} cho tệp {rel_path}.",
                    status_code=404,
                )

            res = import_review(
                attempt_id=int(att_row["id"]),
                mode="json",
                raw_text=raw_text,
                source="drive_file",
                existing_review_path=rel_path,
            )

            imported_name = file_path.name[:-len(".review.json")] + ".imported.json"
            imported_target = file_path.with_name(imported_name)
            file_path.rename(imported_target)

            imported += 1
            results.append(
                {
                    "file": rel_path,
                    "renamed_to": imported_target.relative_to(settings.drive_dir).as_posix(),
                    "attempt_id": res["attempt_id"],
                    "status": res["status"],
                    "accepted_count": len(res["accepted"]),
                    "rejected_count": len(res["rejected"]),
                }
            )
        except Exception as exc:
            msg = exc.message if isinstance(exc, ApiError) else str(exc)
            errors.append({"target": rel_path, "message": msg})
            with get_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO sync_logs (ts, action, target, level, detail)
                    VALUES (?, 'sync_reviews', ?, 'error', ?)
                    """,
                    (utc_now_iso(), rel_path, msg),
                )
                conn.commit()

    return {
        "scanned": scanned,
        "imported": imported,
        "skipped": skipped,
        "errors": errors,
        "results": results,
    }


def get_sync_logs(limit: int = 100) -> list[dict[str, Any]]:
    clamped = max(1, min(int(limit), 500))
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT id, ts, action, target, level, detail FROM sync_logs ORDER BY id DESC LIMIT ?",
            (clamped,),
        ).fetchall()
    return [dict(r) for r in rows]


def get_lesson_history(subject_id: str, code: str) -> dict[str, Any]:
    with get_connection() as conn:
        lesson_row = conn.execute(
            """
            SELECT id, subject_id, code, title
            FROM lessons
            WHERE UPPER(subject_id) = UPPER(?) AND UPPER(code) = UPPER(?)
            """,
            (subject_id, code),
        ).fetchone()
        if lesson_row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy bài học '{subject_id}::{code}'.", status_code=404)

        prog = conn.execute(
            "SELECT * FROM v_lesson_progress WHERE lesson_id = ?",
            (lesson_row["id"],),
        ).fetchone()

        attempts = conn.execute(
            """
            SELECT id, attempt_no, mode, status, time_limit_sec, elapsed_sec,
                   started_at, submitted_at, graded_at, total_score, max_score, export_path
            FROM attempts
            WHERE lesson_id = ?
            ORDER BY attempt_no DESC
            """,
            (lesson_row["id"],),
        ).fetchall()

    return {
        "lesson_key": f"{lesson_row['subject_id']}::{lesson_row['code']}",
        "title": lesson_row["title"],
        "progress": dict(prog) if prog else {
            "lesson_id": lesson_row["id"],
            "status": "not_started",
            "best_score": None,
            "max_score": 0.0,
            "attempts_count": 0,
            "last_attempt_at": None,
        },
        "attempts": [dict(a) for a in attempts],
    }


def list_library(
    *,
    scope: str | None = None,
    subject_id: str | None = None,
    lesson_code: str | None = None,
) -> list[dict[str, Any]]:
    clauses = ["r.active = 1"]
    params: list[Any] = []

    if scope:
        if scope not in ("global", "subject", "lesson"):
            raise ApiError("INVALID_INPUT", "scope phải thuộc global, subject hoặc lesson.", status_code=400)
        clauses.append("r.scope = ?")
        params.append(scope)
    if subject_id:
        clauses.append("UPPER(r.subject_id) = UPPER(?)")
        params.append(subject_id)
    if lesson_code:
        clauses.append("UPPER(l.code) = UPPER(?)")
        params.append(lesson_code)

    where_sql = " AND ".join(clauses)
    with get_connection() as conn:
        rows = conn.execute(
            f"""
            SELECT
              r.id, r.scope, r.subject_id, r.lesson_id, l.code AS lesson_code,
              r.kind, r.title, r.rel_path, r.is_default
            FROM resources r
            LEFT JOIN lessons l ON l.id = r.lesson_id
            WHERE {where_sql}
            ORDER BY
              CASE r.scope WHEN 'global' THEN 1 WHEN 'subject' THEN 2 ELSE 3 END,
              r.subject_id ASC, l.code ASC, r.is_default DESC, r.title ASC
            """,
            params,
        ).fetchall()

    return [
        {
            "id": r["id"],
            "scope": r["scope"],
            "subject_id": r["subject_id"],
            "lesson_id": r["lesson_id"],
            "lesson_code": r["lesson_code"],
            "kind": r["kind"],
            "title": r["title"],
            "rel_path": r["rel_path"],
            "url": _file_url(r["rel_path"]),
            "is_default": bool(r["is_default"]),
        }
        for r in rows
    ]
