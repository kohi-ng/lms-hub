"""Course importer and validator (ported from GAS Validator.gs + v1.2 lab support)."""

from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.config import get_settings
from backend.db import get_connection, init_db, utc_now_iso
from backend.toc import is_toc_filename, resolve_tocs_for_scope

ALLOWED_SCHEMA_VERSIONS = {"1.0", "1.1", "1.2"}
ALLOWED_QUESTION_TYPES = {"mcq", "constructed", "lab"}
ALLOWED_CONSTRUCTED_MODES = {"text", "whiteboard"}
ALLOWED_RESOURCE_TYPES = {"gdoc", "gslides", "pdf", "image", "markdown", "other"}

V1_OPTION_RE = re.compile(r"^([A-Za-z0-9]+)\s*[.):\-]\s*(.+)$")
FRONT_MATTER_RE = re.compile(r"\A---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)")

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"}
MARKDOWN_EXTENSIONS = {".md", ".markdown"}
SYSTEM_EXACT_NAMES = {"lesson.json", "subject.json"}


def _is_non_empty_str(val: Any) -> bool:
    return isinstance(val, str) and bool(val.strip())


def _is_finite_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _matches_folder_prefix(item_id: str, folder_name: str) -> bool:
    if not _is_non_empty_str(item_id) or not _is_non_empty_str(folder_name):
        return False
    return folder_name == item_id or folder_name.startswith(f"{item_id}_")


def _parse_v1_option(raw: str, index: int) -> dict[str, str]:
    trimmed = raw.strip()
    match = V1_OPTION_RE.match(trimmed)
    if match:
        return {"key": match.group(1).strip(), "text": match.group(2).strip()}
    return {"key": chr(65 + (index % 26)), "text": trimmed}


def strip_front_matter(md_text: str) -> str:
    """Strip optional simple YAML front matter at the start of lecture.md."""
    if not md_text:
        return ""
    return FRONT_MATTER_RE.sub("", md_text, count=1).lstrip("\r\n")


def classify_resource_kind(filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext in MARKDOWN_EXTENSIONS:
        return "markdown"
    if ext == ".pdf":
        return "pdf"
    if ext in IMAGE_EXTENSIONS:
        return "image"
    return "other"


def is_ignored_file(filename: str) -> bool:
    lower = filename.lower()
    if filename.startswith("."):
        return True
    if lower in SYSTEM_EXACT_NAMES:
        return True
    if is_toc_filename(filename):
        return True
    if lower.endswith(".review.json") or lower.endswith(".imported.json") or lower.endswith(".pnote"):
        return True
    return False


def validate_subject_data(
    subject: Any,
    folder_name: str | None = None,
) -> dict[str, Any]:
    """Validate subject.json against GAS v1.1/v1.2 rules."""
    errors: list[str] = []
    warnings: list[str] = []

    if not isinstance(subject, dict):
        return {
            "valid": False,
            "errors": ["subject.json phải là một object JSON hợp lệ."],
            "warnings": warnings,
            "normalized": None,
        }

    normalized = copy.deepcopy(subject)
    schema_ver = normalized.get("schema_version")
    if schema_ver not in ALLOWED_SCHEMA_VERSIONS:
        errors.append('schema_version của subject.json phải là "1.0", "1.1" hoặc "1.2".')
    elif schema_ver == "1.0":
        warnings.append('subject.json đang dùng schema_version "1.0", đã tự động nâng cấp lên "1.1".')
        normalized["schema_version"] = "1.1"

    if not _is_non_empty_str(normalized.get("subject_id")):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: subject_id.")
    if not _is_non_empty_str(normalized.get("title")):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: title.")
    if "description" in normalized and normalized["description"] is not None and not isinstance(normalized["description"], str):
        errors.append("Trường description phải là chuỗi.")
    if "color" in normalized and normalized["color"] is not None and not isinstance(normalized["color"], str):
        errors.append("Trường color phải là chuỗi.")
    if "order" in normalized and normalized["order"] is not None and not _is_finite_number(normalized["order"]):
        errors.append("Trường order phải là số.")

    if _is_non_empty_str(folder_name) and _is_non_empty_str(normalized.get("subject_id")):
        if not _matches_folder_prefix(normalized["subject_id"].strip(), folder_name):
            errors.append(
                f'subject_id "{normalized["subject_id"]}" không khớp tên thư mục cha "{folder_name}".'
            )

    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "normalized": normalized,
    }


def _validate_mcq_question(
    q: dict[str, Any],
    q_label: str,
    is_v1: bool,
    errors: list[str],
) -> None:
    modes = q.get("answer_modes")
    if not isinstance(modes, list) or len(modes) != 1 or modes[0] != "choice":
        errors.append(f'{q_label} (mcq): answer_modes phải là ["choice"].')

    options = q.get("options")
    if not isinstance(options, list):
        errors.append(f"{q_label} (mcq): options phải là mảng có ít nhất 2 phương án.")
        return
    if len(options) < 2:
        errors.append(f"{q_label} (mcq): options phải có ít nhất 2 phương án.")

    option_keys: set[str] = set()
    for idx, opt in enumerate(options):
        if is_v1 and isinstance(opt, str):
            opt = _parse_v1_option(opt, idx)
            options[idx] = opt
        if (
            not isinstance(opt, dict)
            or not _is_non_empty_str(opt.get("key"))
            or not _is_non_empty_str(opt.get("text"))
        ):
            errors.append(f"{q_label} (mcq): options[{idx}] phải có key và text không rỗng.")
            continue
        key = opt["key"].strip()
        opt["key"] = key
        opt["text"] = opt["text"].strip()
        if key in option_keys:
            errors.append(f'{q_label} (mcq): options[].key bị trùng "{key}".')
        else:
            option_keys.add(key)

    grading = q.get("grading")
    if isinstance(grading, dict):
        correct_key = grading.get("correct_key")
        if not _is_non_empty_str(correct_key) or correct_key.strip() not in option_keys:
            errors.append(f"{q_label} (mcq): grading.correct_key phải nằm trong options[].key.")


def _validate_constructed_or_lab_question(
    q: dict[str, Any],
    q_label: str,
    q_type: str,
    errors: list[str],
) -> None:
    modes = q.get("answer_modes")
    seen_modes: set[str] = set()
    if not isinstance(modes, list) or len(modes) == 0:
        errors.append(
            f'{q_label} ({q_type}): answer_modes phải khác rỗng và thuộc {{"text", "whiteboard"}}.'
        )
    else:
        for mode in modes:
            if not isinstance(mode, str) or mode not in ALLOWED_CONSTRUCTED_MODES:
                errors.append(f'{q_label} ({q_type}): answer_modes chứa giá trị không hợp lệ "{mode}".')
            elif mode in seen_modes:
                errors.append(f'{q_label} ({q_type}): answer_modes bị trùng "{mode}".')
            else:
                seen_modes.add(mode)

    if "template_md" in q and q["template_md"] is not None and not isinstance(q["template_md"], str):
        errors.append(f"{q_label} ({q_type}): template_md phải là chuỗi hoặc null.")

    grading = q.get("grading")
    if not isinstance(grading, dict):
        return

    if not _is_non_empty_str(grading.get("reference_solution")):
        errors.append(f"{q_label} ({q_type}): thiếu grading.reference_solution.")

    rubric = grading.get("rubric")
    if not isinstance(rubric, list) or len(rubric) == 0:
        errors.append(f"{q_label} ({q_type}): grading.rubric phải là mảng khác rỗng.")
        return

    rubric_sum = 0.0
    all_points_valid = True
    for r_idx, item in enumerate(rubric):
        if (
            not isinstance(item, dict)
            or not _is_non_empty_str(item.get("criterion"))
            or not _is_finite_number(item.get("points"))
            or float(item["points"]) <= 0
        ):
            errors.append(
                f"{q_label} ({q_type}): rubric[{r_idx}] phải có criterion (chuỗi) và points (số > 0)."
            )
            all_points_valid = False
        else:
            rubric_sum += float(item["points"])

    if all_points_valid and _is_finite_number(q.get("points")):
        if abs(rubric_sum - float(q["points"])) > 1e-6:
            errors.append(
                f"{q_label} ({q_type}): tổng rubric[].points ({rubric_sum:g}) khác points của câu ({float(q['points']):g})."
            )


def validate_lesson_data(
    lesson: Any,
    *,
    folder_name: str | None = None,
    subject_folder_name: str | None = None,
    subject_id: str | None = None,
    assets_files: set[str] | None = None,
    lesson_files: set[str] | None = None,
) -> dict[str, Any]:
    """Validate lesson.json against GAS v1.0/v1.1 and lms-hub v1.2 rules."""
    errors: list[str] = []
    warnings: list[str] = []

    if not isinstance(lesson, dict):
        return {
            "valid": False,
            "errors": ["lesson.json phải là một object JSON hợp lệ."],
            "warnings": warnings,
            "normalized": None,
        }

    normalized = copy.deepcopy(lesson)
    schema_ver = normalized.get("schema_version")
    is_v1 = schema_ver == "1.0"

    if schema_ver not in ALLOWED_SCHEMA_VERSIONS:
        errors.append('schema_version phải là "1.0", "1.1" hoặc "1.2".')
    elif is_v1:
        warnings.append(
            'schema_version "1.0" đã tự động nâng cấp lên "1.1" (options dạng chuỗi được chuyển sang {key, text}).'
        )
        normalized["schema_version"] = "1.1"

    if not _is_non_empty_str(normalized.get("subject_id")):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: subject_id.")
    if not _is_non_empty_str(normalized.get("lesson_id")):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: lesson_id.")
    if not _is_non_empty_str(normalized.get("title")):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: title.")
    if not _is_finite_number(normalized.get("order")):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: order (phải là số).")
    if "summary" in normalized and normalized["summary"] is not None and not isinstance(normalized["summary"], str):
        errors.append("Trường summary phải là chuỗi.")

    # Folder and parent subject checks
    if _is_non_empty_str(folder_name) and _is_non_empty_str(normalized.get("lesson_id")):
        if not _matches_folder_prefix(normalized["lesson_id"].strip(), folder_name):
            errors.append(
                f'lesson_id "{normalized["lesson_id"]}" không khớp tên thư mục bài "{folder_name}".'
            )
    if _is_non_empty_str(subject_id) and _is_non_empty_str(normalized.get("subject_id")):
        if normalized["subject_id"].strip() != subject_id.strip():
            errors.append(
                f'subject_id "{normalized["subject_id"]}" không khớp môn học cha "{subject_id}".'
            )
    if _is_non_empty_str(subject_folder_name) and _is_non_empty_str(normalized.get("subject_id")):
        if not _matches_folder_prefix(normalized["subject_id"].strip(), subject_folder_name):
            errors.append(
                f'subject_id "{normalized["subject_id"]}" không khớp tên thư mục môn "{subject_folder_name}".'
            )

    # Validate resources[]
    if "resources" in normalized and normalized["resources"] is not None:
        resources = normalized["resources"]
        if not isinstance(resources, list):
            errors.append("Trường resources phải là mảng.")
        else:
            for r_idx, res in enumerate(resources):
                if not isinstance(res, dict):
                    errors.append(f"resources[{r_idx}] phải là object.")
                    continue
                r_type = res.get("type")
                if not _is_non_empty_str(r_type) or r_type not in ALLOWED_RESOURCE_TYPES:
                    errors.append(
                        f"resources[{r_idx}].type phải thuộc {{gdoc, gslides, pdf, image, markdown, other}}."
                    )
                elif r_type in ("gdoc", "gslides"):
                    warnings.append(
                        f'resources[{r_idx}] kiểu "{r_type}" ({res.get("name", "")}) không còn được hỗ trợ trực tiếp; '
                        "hãy xuất sang tệp .md hoặc .pdf."
                    )
                if not _is_non_empty_str(res.get("title")):
                    errors.append(f"resources[{r_idx}].title thiếu hoặc rỗng.")
                if not _is_non_empty_str(res.get("name")):
                    errors.append(f"resources[{r_idx}].name thiếu hoặc rỗng.")
                elif lesson_files is not None and r_type not in ("gdoc", "gslides"):
                    if res["name"].strip() not in lesson_files:
                        warnings.append(
                            f'resources[{r_idx}].name "{res["name"]}" không tìm thấy trong thư mục bài học.'
                        )
                if "is_default" in res and not isinstance(res["is_default"], bool):
                    errors.append(f"resources[{r_idx}].is_default phải là boolean.")

    # Validate questions[]
    questions = normalized.get("questions")
    if not isinstance(questions, list):
        errors.append("Thiếu hoặc sai kiểu trường bắt buộc: questions (phải là mảng).")
    else:
        seen_qids: set[str] = set()
        for idx, q in enumerate(questions):
            q_label = f"questions[{idx}]"
            if not isinstance(q, dict):
                errors.append(f"{q_label}: phải là object.")
                continue

            qid = q.get("id")
            if not _is_non_empty_str(qid):
                errors.append(f"{q_label}: thiếu hoặc sai kiểu id.")
            else:
                qid_clean = qid.strip()
                q["id"] = qid_clean
                if qid_clean in seen_qids:
                    errors.append(f'{q_label}: qid bị trùng "{qid_clean}".')
                else:
                    seen_qids.add(qid_clean)

            q_type = q.get("type")
            if q_type not in ALLOWED_QUESTION_TYPES:
                errors.append(f'{q_label}: type phải là "mcq", "constructed" hoặc "lab".')

            pts = q.get("points")
            if not _is_finite_number(pts) or float(pts) <= 0:
                errors.append(f"{q_label}: points phải là số > 0.")

            if not _is_non_empty_str(q.get("prompt_md")):
                errors.append(f"{q_label}: thiếu prompt_md.")

            bg = q.get("background_asset")
            if bg is not None:
                if not _is_non_empty_str(bg):
                    errors.append(f"{q_label}: background_asset phải là null hoặc tên tệp hợp lệ.")
                elif assets_files is not None and bg.strip() not in assets_files:
                    warnings.append(
                        f'{q_label}: background_asset "{bg}" không tồn tại trong thư mục assets/.'
                    )

            if not isinstance(q.get("answer_modes"), list):
                errors.append(f"{q_label}: answer_modes phải là mảng.")

            if not isinstance(q.get("grading"), dict):
                errors.append(f"{q_label}: thiếu object grading.")

            if q_type == "mcq":
                _validate_mcq_question(q, q_label, is_v1, errors)
            elif q_type in ("constructed", "lab"):
                _validate_constructed_or_lab_question(q, q_label, q_type, errors)

    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "normalized": normalized,
    }


def _sha256_bytes(*chunks: bytes) -> str:
    h = hashlib.sha256()
    for chunk in chunks:
        h.update(chunk)
    return h.hexdigest()


def _question_content_hash(q: dict[str, Any]) -> str:
    canonical = json.dumps(q, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return _sha256_bytes(canonical)


def _scan_dir_files(directory: Path) -> list[Path]:
    if not directory.is_dir():
        return []
    found: list[Path] = []
    for path in sorted(directory.rglob("*")):
        if not path.is_file():
            continue
        rel_parts = path.relative_to(directory).parts
        if any(part.startswith(".") for part in rel_parts):
            continue
        if is_ignored_file(path.name):
            continue
        found.append(path)
    return found


def _record_log(
    conn: Any,
    *,
    dry_run: bool,
    action: str,
    target: str,
    level: str,
    detail: str,
) -> None:
    if dry_run or conn is None:
        return
    conn.execute(
        """
        INSERT INTO sync_logs (ts, action, target, level, detail)
        VALUES (?, ?, ?, ?, ?)
        """,
        (utc_now_iso(), action, target, level, detail),
    )


def import_courses(
    drive_dir: Path | None = None,
    db_path: Path | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Scan <drive_dir>/courses and upsert subjects, lessons, questions, and 3-tier resources."""
    started = time.monotonic()
    settings = get_settings()
    base_drive = Path(drive_dir) if drive_dir is not None else settings.drive_dir
    courses_dir = base_drive / "courses"

    if not dry_run:
        init_db(db_path=db_path)

    errors: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []
    imported_subjects = 0
    imported_lessons = 0
    imported_questions = 0
    imported_resources = 0
    changed = False

    if not courses_dir.is_dir():
        msg = f"Không tìm thấy thư mục học liệu: {courses_dir}"
        errors.append({"target": "courses/", "message": msg})
        if not dry_run:
            with get_connection(db_path=db_path) as conn:
                _record_log(
                    conn,
                    dry_run=False,
                    action="import_courses",
                    target="courses/",
                    level="error",
                    detail=msg,
                )
                conn.commit()
        return {
            "subjects": 0,
            "lessons": 0,
            "questions": 0,
            "resources": 0,
            "changed": False,
            "errors": errors,
            "warnings": warnings,
            "duration_ms": int((time.monotonic() - started) * 1000),
        }

    conn = None if dry_run else get_connection(db_path=db_path)
    try:
        now = utc_now_iso()
        seen_subject_ids: set[str] = set()
        seen_lesson_keys: set[tuple[str, str]] = set()
        seen_resource_paths: set[str] = set()

        def upsert_resource(
            *,
            scope: str,
            subject_id: str | None,
            lesson_id: int | None,
            file_path: Path,
            title: str | None = None,
            is_default: bool = False,
            toc_dict: dict[str, Any] | None = None,
            toc_rel_path: str | None = None,
        ) -> None:
            nonlocal imported_resources, changed
            rel_path = file_path.relative_to(courses_dir).as_posix()
            seen_resource_paths.add(rel_path)
            imported_resources += 1
            if dry_run or conn is None:
                return
            kind = classify_resource_kind(file_path.name)
            res_title = title or file_path.name
            is_def_int = 1 if is_default else 0
            toc_json_str = json.dumps(toc_dict, ensure_ascii=False) if toc_dict is not None else None
            try:
                st = file_path.stat()
                size_bytes = int(st.st_size)
                file_mtime = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            except OSError:
                size_bytes = None
                file_mtime = None

            existing_res = conn.execute(
                """
                SELECT scope, subject_id, lesson_id, kind, title, display_title, origin,
                       size_bytes, file_mtime, is_default, active, trashed_at, toc_json, toc_rel_path
                FROM resources
                WHERE rel_path = ?
                """,
                (rel_path,),
            ).fetchone()

            if existing_res is None:
                changed = True
                conn.execute(
                    """
                    INSERT INTO resources (
                      scope, subject_id, lesson_id, kind, title, display_title, origin,
                      size_bytes, file_mtime, rel_path, is_default, active, trashed_at, trash_rel_path,
                      toc_json, toc_rel_path
                    ) VALUES (?, ?, ?, ?, ?, NULL, 'scan', ?, ?, ?, ?, 1, NULL, NULL, ?, ?)
                    """,
                    (
                        scope,
                        subject_id,
                        lesson_id,
                        kind,
                        res_title,
                        size_bytes,
                        file_mtime,
                        rel_path,
                        is_def_int,
                        toc_json_str,
                        toc_rel_path,
                    ),
                )
            elif existing_res["trashed_at"] is not None:
                # Manually copied back over a trashed path -> treat as a fresh scanned file.
                changed = True
                conn.execute(
                    """
                    UPDATE resources
                    SET scope = ?, subject_id = ?, lesson_id = ?, kind = ?, title = ?,
                        display_title = NULL, origin = 'scan', size_bytes = ?, file_mtime = ?,
                        is_default = ?, active = 1, trashed_at = NULL, trash_rel_path = NULL,
                        toc_json = ?, toc_rel_path = ?
                    WHERE rel_path = ?
                    """,
                    (
                        scope,
                        subject_id,
                        lesson_id,
                        kind,
                        res_title,
                        size_bytes,
                        file_mtime,
                        is_def_int,
                        toc_json_str,
                        toc_rel_path,
                        rel_path,
                    ),
                )
            else:
                # Preserve user-managed display_title, origin ('upload'|'note'), and user-set is_default.
                keep_is_default = (
                    int(existing_res["is_default"])
                    if existing_res["origin"] in ("upload", "note") or int(existing_res["is_default"]) == 1
                    else is_def_int
                )
                if (
                    existing_res["scope"],
                    existing_res["subject_id"],
                    existing_res["lesson_id"],
                    existing_res["kind"],
                    existing_res["title"],
                    existing_res["size_bytes"],
                    existing_res["file_mtime"],
                    int(existing_res["is_default"]),
                    int(existing_res["active"]),
                    existing_res["toc_json"],
                    existing_res["toc_rel_path"],
                ) != (
                    scope,
                    subject_id,
                    lesson_id,
                    kind,
                    res_title,
                    size_bytes,
                    file_mtime,
                    keep_is_default,
                    1,
                    toc_json_str,
                    toc_rel_path,
                ):
                    changed = True
                    conn.execute(
                        """
                        UPDATE resources
                        SET scope = ?, subject_id = ?, lesson_id = ?, kind = ?, title = ?,
                            size_bytes = ?, file_mtime = ?, is_default = ?, active = 1,
                            toc_json = ?, toc_rel_path = ?
                        WHERE rel_path = ?
                        """,
                        (
                            scope,
                            subject_id,
                            lesson_id,
                            kind,
                            res_title,
                            size_bytes,
                            file_mtime,
                            keep_is_default,
                            toc_json_str,
                            toc_rel_path,
                            rel_path,
                        ),
                    )

        def _record_toc_diagnostics(toc_errs: list[dict[str, str]], toc_warns: list[dict[str, str]]) -> None:
            for item in toc_errs:
                warnings.append(item)
                _record_log(
                    conn,
                    dry_run=dry_run,
                    action="import_courses",
                    target=item["target"],
                    level="warning",
                    detail=item["message"],
                )
            for item in toc_warns:
                warnings.append(item)
                _record_log(
                    conn,
                    dry_run=dry_run,
                    action="import_courses",
                    target=item["target"],
                    level="warning",
                    detail=item["message"],
                )

        # Tier 1: courses/_library/ (global)
        global_lib_dir = courses_dir / "_library"
        global_files = _scan_dir_files(global_lib_dir)
        global_tocs, g_toc_errs, g_toc_warns = resolve_tocs_for_scope([global_lib_dir], global_files, courses_dir)
        _record_toc_diagnostics(g_toc_errs, g_toc_warns)
        for fpath in global_files:
            rel_p = fpath.relative_to(courses_dir).as_posix()
            toc_pair = global_tocs.get(rel_p)
            upsert_resource(
                scope="global",
                subject_id=None,
                lesson_id=None,
                file_path=fpath,
                toc_dict=toc_pair[0] if toc_pair else None,
                toc_rel_path=toc_pair[1] if toc_pair else None,
            )

        # Subjects under courses/<MaMon>_<TenMon>/
        for subj_dir in sorted(courses_dir.iterdir()):
            if not subj_dir.is_dir():
                continue
            if subj_dir.name.startswith(".") or subj_dir.name in ("_library", "_trash"):
                continue

            subj_json_path = subj_dir / "subject.json"
            if not subj_json_path.is_file():
                continue

            subj_rel = subj_dir.relative_to(courses_dir).as_posix()
            try:
                raw_subj = json.loads(subj_json_path.read_text(encoding="utf-8"))
            except Exception as exc:
                msg = f"Lỗi đọc JSON subject.json: {exc}"
                errors.append({"target": f"{subj_rel}/subject.json", "message": msg})
                _record_log(
                    conn,
                    dry_run=dry_run,
                    action="import_courses",
                    target=f"{subj_rel}/subject.json",
                    level="error",
                    detail=msg,
                )
                continue

            s_val = validate_subject_data(raw_subj, folder_name=subj_dir.name)
            for w in s_val["warnings"]:
                warnings.append({"target": f"{subj_rel}/subject.json", "message": w})
                _record_log(
                    conn,
                    dry_run=dry_run,
                    action="import_courses",
                    target=f"{subj_rel}/subject.json",
                    level="warning",
                    detail=w,
                )
            if not s_val["valid"]:
                for e in s_val["errors"]:
                    errors.append({"target": f"{subj_rel}/subject.json", "message": e})
                    _record_log(
                        conn,
                        dry_run=dry_run,
                        action="import_courses",
                        target=f"{subj_rel}/subject.json",
                        level="error",
                        detail=e,
                    )
                continue

            subj_norm = s_val["normalized"]
            subject_id = subj_norm["subject_id"].strip()
            seen_subject_ids.add(subject_id)
            imported_subjects += 1

            if not dry_run and conn is not None:
                s_title = subj_norm["title"].strip()
                s_desc = str(subj_norm.get("description") or "")
                s_color = str(subj_norm.get("color") or "#477de8")
                s_order = int(subj_norm.get("order") or 0)
                existing_subj = conn.execute(
                    "SELECT title, description, color, sort_order, active, source_dir FROM subjects WHERE id = ?",
                    (subject_id,),
                ).fetchone()
                if existing_subj is None or (
                    existing_subj["title"],
                    existing_subj["description"],
                    existing_subj["color"],
                    int(existing_subj["sort_order"]),
                    int(existing_subj["active"]),
                    existing_subj["source_dir"],
                ) != (s_title, s_desc, s_color, s_order, 1, subj_rel):
                    changed = True
                    conn.execute(
                        """
                        INSERT INTO subjects (id, title, description, color, sort_order, active, source_dir, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                          title = excluded.title,
                          description = excluded.description,
                          color = excluded.color,
                          sort_order = excluded.sort_order,
                          active = 1,
                          source_dir = excluded.source_dir,
                          updated_at = excluded.updated_at
                        """,
                        (subject_id, s_title, s_desc, s_color, s_order, subj_rel, now, now),
                    )

            # Tier 2: courses/<MaMon>_<TenMon>/_library/ (subject)
            subj_lib_dir = subj_dir / "_library"
            subj_files = _scan_dir_files(subj_lib_dir)
            subj_tocs, s_toc_errs, s_toc_warns = resolve_tocs_for_scope([subj_lib_dir], subj_files, courses_dir)
            _record_toc_diagnostics(s_toc_errs, s_toc_warns)
            for fpath in subj_files:
                rel_p = fpath.relative_to(courses_dir).as_posix()
                toc_pair = subj_tocs.get(rel_p)
                upsert_resource(
                    scope="subject",
                    subject_id=subject_id,
                    lesson_id=None,
                    file_path=fpath,
                    toc_dict=toc_pair[0] if toc_pair else None,
                    toc_rel_path=toc_pair[1] if toc_pair else None,
                )

            # Lessons under courses/<MaMon>_<TenMon>/<MaBai>_<TenBai>/
            for lesson_dir in sorted(subj_dir.iterdir()):
                if not lesson_dir.is_dir():
                    continue
                if lesson_dir.name.startswith(".") or lesson_dir.name == "_library":
                    continue

                lesson_json_path = lesson_dir / "lesson.json"
                if not lesson_json_path.is_file():
                    continue

                lesson_rel = lesson_dir.relative_to(courses_dir).as_posix()
                try:
                    raw_lesson_bytes = lesson_json_path.read_bytes()
                    raw_lesson = json.loads(raw_lesson_bytes.decode("utf-8"))
                except Exception as exc:
                    msg = f"Lỗi đọc JSON lesson.json: {exc}"
                    errors.append({"target": f"{lesson_rel}/lesson.json", "message": msg})
                    _record_log(
                        conn,
                        dry_run=dry_run,
                        action="import_courses",
                        target=f"{lesson_rel}/lesson.json",
                        level="error",
                        detail=msg,
                    )
                    continue

                try:
                    assets_dir = lesson_dir / "assets"
                    materials_dir = lesson_dir / "materials"
                    assets_file_names = (
                        {p.name for p in assets_dir.iterdir() if p.is_file() and not p.name.startswith(".")}
                        if assets_dir.is_dir()
                        else set()
                    )
                    lesson_file_names: set[str] = set()
                    for p in lesson_dir.iterdir():
                        if p.is_file() and not is_ignored_file(p.name):
                            lesson_file_names.add(p.name)
                    for sub_d in (materials_dir, assets_dir):
                        for p in _scan_dir_files(sub_d):
                            lesson_file_names.add(p.name)

                    l_val = validate_lesson_data(
                        raw_lesson,
                        folder_name=lesson_dir.name,
                        subject_folder_name=subj_dir.name,
                        subject_id=subject_id,
                        assets_files=assets_file_names,
                        lesson_files=lesson_file_names,
                    )
                    for w in l_val["warnings"]:
                        warnings.append({"target": f"{lesson_rel}/lesson.json", "message": w})
                        _record_log(
                            conn,
                            dry_run=dry_run,
                            action="import_courses",
                            target=f"{lesson_rel}/lesson.json",
                            level="warning",
                            detail=w,
                        )
                    if not l_val["valid"]:
                        for e in l_val["errors"]:
                            errors.append({"target": f"{lesson_rel}/lesson.json", "message": e})
                            _record_log(
                                conn,
                                dry_run=dry_run,
                                action="import_courses",
                                target=f"{lesson_rel}/lesson.json",
                                level="error",
                                detail=e,
                            )
                        continue

                    l_norm = l_val["normalized"]
                    lesson_code = l_norm["lesson_id"].strip()
                    seen_lesson_keys.add((subject_id, lesson_code))
                    imported_lessons += 1

                    lecture_path = lesson_dir / "lecture.md"
                    lecture_bytes = lecture_path.read_bytes() if lecture_path.is_file() else b""
                    lecture_md = (
                        strip_front_matter(lecture_bytes.decode("utf-8"))
                        if lecture_path.is_file()
                        else None
                    )
                    content_hash = _sha256_bytes(raw_lesson_bytes, b"\0", lecture_bytes)

                    lesson_questions = l_norm.get("questions", [])
                    imported_questions += len(lesson_questions)

                    lesson_db_id: int | None = None
                    if not dry_run and conn is not None:
                        existing_lesson = conn.execute(
                            "SELECT id, content_hash, active FROM lessons WHERE subject_id = ? AND code = ?",
                            (subject_id, lesson_code),
                        ).fetchone()

                        skip_questions = (
                            existing_lesson is not None
                            and existing_lesson["content_hash"] == content_hash
                            and int(existing_lesson["active"]) == 1
                        )

                        if existing_lesson is None:
                            changed = True
                            cur = conn.execute(
                                """
                                INSERT INTO lessons (
                                  subject_id, code, title, summary, sort_order,
                                  lecture_md, source_dir, content_hash, active, created_at, updated_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                                """,
                                (
                                    subject_id,
                                    lesson_code,
                                    l_norm["title"].strip(),
                                    str(l_norm.get("summary") or ""),
                                    int(l_norm.get("order") or 0),
                                    lecture_md,
                                    lesson_rel,
                                    content_hash,
                                    now,
                                    now,
                                ),
                            )
                            lesson_db_id = int(cur.lastrowid)
                        else:
                            lesson_db_id = int(existing_lesson["id"])
                            if not skip_questions or int(existing_lesson["active"]) != 1:
                                changed = True
                                conn.execute(
                                    """
                                    UPDATE lessons
                                    SET title = ?, summary = ?, sort_order = ?, lecture_md = ?,
                                        source_dir = ?, content_hash = ?, active = 1, updated_at = ?
                                    WHERE id = ?
                                    """,
                                    (
                                        l_norm["title"].strip(),
                                        str(l_norm.get("summary") or ""),
                                        int(l_norm.get("order") or 0),
                                        lecture_md,
                                        lesson_rel,
                                        content_hash,
                                        now,
                                        lesson_db_id,
                                    ),
                                )

                        if not skip_questions:
                            seen_qids_for_lesson: set[str] = set()
                            for q_idx, q in enumerate(lesson_questions):
                                qid = q["id"]
                                seen_qids_for_lesson.add(qid)
                                q_hash = _question_content_hash(q)
                                grading = q.get("grading") or {}
                                explanation_md = grading.get("explanation") if q["type"] == "mcq" else None
                                ref_solution = (
                                    grading.get("reference_solution")
                                    if q["type"] in ("constructed", "lab")
                                    else None
                                )
                                answer_modes_json = json.dumps(q["answer_modes"], ensure_ascii=False)
                                bg_asset = q.get("background_asset")
                                template_md = q.get("template_md")

                                existing_q = conn.execute(
                                    "SELECT id, content_hash FROM questions WHERE lesson_id = ? AND qid = ?",
                                    (lesson_db_id, qid),
                                ).fetchone()

                                if existing_q is None:
                                    q_cur = conn.execute(
                                        """
                                        INSERT INTO questions (
                                          lesson_id, qid, type, sort_order, points, prompt_md,
                                          answer_modes, background_asset, template_md,
                                          explanation_md, reference_solution, content_hash, active
                                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
                                        """,
                                        (
                                            lesson_db_id,
                                            qid,
                                            q["type"],
                                            q_idx + 1,
                                            float(q["points"]),
                                            q["prompt_md"],
                                            answer_modes_json,
                                            bg_asset,
                                            template_md,
                                            explanation_md,
                                            ref_solution,
                                            q_hash,
                                        ),
                                    )
                                    q_db_id = int(q_cur.lastrowid)
                                else:
                                    q_db_id = int(existing_q["id"])
                                    if existing_q["content_hash"] and existing_q["content_hash"] != q_hash:
                                        has_answers = conn.execute(
                                            "SELECT 1 FROM answers WHERE question_id = ? LIMIT 1",
                                            (q_db_id,),
                                        ).fetchone()
                                        if has_answers:
                                            warn_msg = (
                                                f"Đề câu {qid} ({subject_id}::{lesson_code}) đã đổi sau khi có bài làm; "
                                                "không tự chấm lại."
                                            )
                                            warnings.append(
                                                {"target": f"{lesson_rel}/lesson.json#{qid}", "message": warn_msg}
                                            )
                                            _record_log(
                                                conn,
                                                dry_run=False,
                                                action="import_courses",
                                                target=f"{lesson_rel}/lesson.json#{qid}",
                                                level="warning",
                                                detail=warn_msg,
                                            )

                                    conn.execute(
                                        """
                                        UPDATE questions
                                        SET type = ?, sort_order = ?, points = ?, prompt_md = ?,
                                            answer_modes = ?, background_asset = ?, template_md = ?,
                                            explanation_md = ?, reference_solution = ?, content_hash = ?, active = 1
                                        WHERE id = ?
                                        """,
                                        (
                                            q["type"],
                                            q_idx + 1,
                                            float(q["points"]),
                                            q["prompt_md"],
                                            answer_modes_json,
                                            bg_asset,
                                            template_md,
                                            explanation_md,
                                            ref_solution,
                                            q_hash,
                                            q_db_id,
                                        ),
                                    )

                                # Upsert MCQ options and rubric criteria (safe: only depend on questions.id)
                                conn.execute("DELETE FROM mcq_options WHERE question_id = ?", (q_db_id,))
                                if q["type"] == "mcq":
                                    correct_key = str(grading.get("correct_key", "")).strip()
                                    for opt_idx, opt in enumerate(q.get("options", [])):
                                        conn.execute(
                                            """
                                            INSERT INTO mcq_options (question_id, key, text, is_correct, sort_order)
                                            VALUES (?, ?, ?, ?, ?)
                                            """,
                                            (
                                                q_db_id,
                                                opt["key"],
                                                opt["text"],
                                                1 if opt["key"] == correct_key else 0,
                                                opt_idx + 1,
                                            ),
                                        )

                                conn.execute("DELETE FROM rubric_criteria WHERE question_id = ?", (q_db_id,))
                                if q["type"] in ("constructed", "lab"):
                                    for r_idx, r_item in enumerate(grading.get("rubric", [])):
                                        conn.execute(
                                            """
                                            INSERT INTO rubric_criteria (question_id, sort_order, criterion, points)
                                            VALUES (?, ?, ?, ?)
                                            """,
                                            (
                                                q_db_id,
                                                r_idx + 1,
                                                r_item["criterion"].strip(),
                                                float(r_item["points"]),
                                            ),
                                        )

                            # Soft-deactivate questions removed from lesson.json
                            if seen_qids_for_lesson:
                                placeholders = ",".join("?" for _ in seen_qids_for_lesson)
                                conn.execute(
                                    f"UPDATE questions SET active = 0 WHERE lesson_id = ? AND qid NOT IN ({placeholders})",
                                    (lesson_db_id, *seen_qids_for_lesson),
                                )
                            else:
                                conn.execute(
                                    "UPDATE questions SET active = 0 WHERE lesson_id = ?",
                                    (lesson_db_id,),
                                )

                    # Tier 3: lesson resources (root non-ignored files, materials/, assets/)
                    declared_meta: dict[str, dict[str, Any]] = {}
                    explicit_default_name: str | None = None
                    for res in l_norm.get("resources") or []:
                        if isinstance(res, dict) and _is_non_empty_str(res.get("name")):
                            r_name = res["name"].strip()
                            declared_meta[r_name] = res
                            if res.get("is_default") is True and explicit_default_name is None:
                                explicit_default_name = r_name

                    lesson_resource_files: list[Path] = []
                    for p in sorted(lesson_dir.iterdir()):
                        if p.is_file() and not is_ignored_file(p.name):
                            lesson_resource_files.append(p)
                    lesson_resource_files.extend(_scan_dir_files(materials_dir))
                    lesson_resource_files.extend(_scan_dir_files(assets_dir))

                    lesson_tocs, l_toc_errs, l_toc_warns = resolve_tocs_for_scope(
                        [lesson_dir, materials_dir], lesson_resource_files, courses_dir
                    )
                    _record_toc_diagnostics(l_toc_errs, l_toc_warns)

                    # Sync lecture.md custom JSON TOC onto lessons.lecture_toc_json
                    if not dry_run and conn is not None and lesson_db_id is not None:
                        lecture_rel = lecture_path.relative_to(courses_dir).as_posix() if lecture_path.is_file() else None
                        lecture_toc_pair = lesson_tocs.get(lecture_rel) if lecture_rel else None
                        new_ltoc_json = (
                            json.dumps(lecture_toc_pair[0], ensure_ascii=False) if lecture_toc_pair else None
                        )
                        new_ltoc_rel = lecture_toc_pair[1] if lecture_toc_pair else None
                        cur_ltoc = conn.execute(
                            "SELECT lecture_toc_json, lecture_toc_rel_path FROM lessons WHERE id = ?",
                            (lesson_db_id,),
                        ).fetchone()
                        if cur_ltoc is not None and (
                            cur_ltoc["lecture_toc_json"] != new_ltoc_json
                            or cur_ltoc["lecture_toc_rel_path"] != new_ltoc_rel
                        ):
                            changed = True
                            conn.execute(
                                """
                                UPDATE lessons
                                SET lecture_toc_json = ?, lecture_toc_rel_path = ?, updated_at = ?
                                WHERE id = ?
                                """,
                                (new_ltoc_json, new_ltoc_rel, now, lesson_db_id),
                            )

                    for fpath in lesson_resource_files:
                        meta = declared_meta.get(fpath.name, {})
                        if explicit_default_name is not None:
                            is_def = fpath.name == explicit_default_name
                        else:
                            is_def = fpath.name.lower() == "lecture.md"
                        rel_p = fpath.relative_to(courses_dir).as_posix()
                        toc_pair = lesson_tocs.get(rel_p)
                        upsert_resource(
                            scope="lesson",
                            subject_id=subject_id,
                            lesson_id=lesson_db_id,
                            file_path=fpath,
                            title=str(meta.get("title") or fpath.name),
                            is_default=is_def,
                            toc_dict=toc_pair[0] if toc_pair else None,
                            toc_rel_path=toc_pair[1] if toc_pair else None,
                        )
                except Exception as exc:
                    msg = f"Lỗi không mong muốn khi nạp bài {lesson_rel}: {exc}"
                    errors.append({"target": f"{lesson_rel}/lesson.json", "message": msg})
                    _record_log(
                        conn,
                        dry_run=dry_run,
                        action="import_courses",
                        target=f"{lesson_rel}/lesson.json",
                        level="error",
                        detail=msg,
                    )

        # Soft-deactivate subjects, lessons, and resources that disappeared from disk.
        if not dry_run and conn is not None:
            for row in conn.execute(
                "SELECT id FROM subjects WHERE source_dir IS NOT NULL AND active = 1"
            ).fetchall():
                if row["id"] not in seen_subject_ids:
                    changed = True
                    conn.execute(
                        "UPDATE subjects SET active = 0, updated_at = ? WHERE id = ?",
                        (now, row["id"]),
                    )

            for row in conn.execute(
                "SELECT id, subject_id, code FROM lessons WHERE source_dir IS NOT NULL AND active = 1"
            ).fetchall():
                if (row["subject_id"], row["code"]) not in seen_lesson_keys:
                    changed = True
                    conn.execute(
                        "UPDATE lessons SET active = 0, updated_at = ? WHERE id = ?",
                        (now, row["id"]),
                    )

            for row in conn.execute(
                "SELECT id, rel_path FROM resources WHERE active = 1 AND trashed_at IS NULL"
            ).fetchall():
                if row["rel_path"] not in seen_resource_paths:
                    changed = True
                    conn.execute("UPDATE resources SET active = 0 WHERE id = ?", (row["id"],))

            _record_log(
                conn,
                dry_run=False,
                action="import_courses",
                target="courses/",
                level="info",
                detail=(
                    f"Import hoàn tất: {imported_subjects} môn, {imported_lessons} bài, "
                    f"{imported_questions} câu, {imported_resources} tài nguyên, "
                    f"{len(errors)} lỗi, {len(warnings)} cảnh báo."
                ),
            )
            conn.commit()
    finally:
        if conn is not None:
            conn.close()

    return {
        "subjects": imported_subjects,
        "lessons": imported_lessons,
        "questions": imported_questions,
        "resources": imported_resources,
        "changed": changed,
        "errors": errors,
        "warnings": warnings,
        "duration_ms": int((time.monotonic() - started) * 1000),
    }
