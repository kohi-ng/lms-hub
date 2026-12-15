"""Manageable 3-tier Library service (query, upload, notes, patch, soft-delete, restore)."""

from __future__ import annotations

import shutil
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, BinaryIO

from backend.config import get_settings
from backend.db import begin_immediate, get_connection, utc_now_iso
from backend.errors import ApiError
from backend.export import sanitize_slug
from backend.files import (
    MAX_LIBRARY_BATCH_BYTES,
    MAX_LIBRARY_NOTE_BYTES,
    read_and_validate_library_stream,
    sanitize_library_filename,
    write_bytes_atomic,
)


def _fold_vietnamese(text: str) -> str:
    if not text:
        return ""
    s = text.replace("đ", "d").replace("Đ", "D")
    nfkd = unicodedata.normalize("NFKD", s)
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower()


def _file_url(rel_path: str) -> str:
    return f"api/files/{rel_path.lstrip('/')}"


def _format_resource_row(row: Any) -> dict[str, Any]:
    raw_title = row["title"]
    disp = row["display_title"]
    effective_title = disp.strip() if isinstance(disp, str) and disp.strip() else raw_title
    return {
        "id": int(row["id"]),
        "scope": row["scope"],
        "subject_id": row["subject_id"],
        "subject_title": row["subject_title"],
        "lesson_id": row["lesson_id"],
        "lesson_code": row["lesson_code"],
        "lesson_title": row["lesson_title"],
        "kind": row["kind"],
        "title": effective_title,
        "raw_title": raw_title,
        "display_title": disp,
        "rel_path": row["rel_path"],
        "url": _file_url(row["rel_path"]),
        "is_default": bool(row["is_default"]),
        "origin": row["origin"] or "scan",
        "size_bytes": row["size_bytes"],
        "file_mtime": row["file_mtime"],
        "trashed_at": row["trashed_at"],
    }


def _resolve_scope_destination(
    conn: Any,
    courses_root: Path,
    *,
    scope: str,
    subject_id: str | None,
    lesson_code: str | None,
) -> tuple[Path, str | None, int | None]:
    """Validate scope/subject/lesson and return (dest_dir_abs, resolved_subject_id, resolved_lesson_id)."""
    if scope == "global":
        dest = courses_root / "_library"
        resolved_sid = None
        resolved_lid = None
    elif scope == "subject":
        if not subject_id or not subject_id.strip():
            raise ApiError("INVALID_INPUT", "Tầng môn học yêu cầu cung cấp subject_id.", status_code=400)
        s_row = conn.execute(
            "SELECT id, source_dir FROM subjects WHERE UPPER(id) = UPPER(?) AND active = 1",
            (subject_id.strip(),),
        ).fetchone()
        if s_row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy môn học '{subject_id}'.", status_code=404)
        resolved_sid = s_row["id"]
        resolved_lid = None
        s_dir = s_row["source_dir"] or sanitize_slug(resolved_sid, max_len=40)
        dest = courses_root / s_dir / "_library"
    elif scope == "lesson":
        if not subject_id or not subject_id.strip() or not lesson_code or not lesson_code.strip():
            raise ApiError(
                "INVALID_INPUT",
                "Tầng bài học yêu cầu cung cấp đầy đủ subject_id và lesson_code.",
                status_code=400,
            )
        l_row = conn.execute(
            """
            SELECT l.id, l.subject_id, l.code, l.source_dir, s.source_dir AS subj_source_dir
            FROM lessons l
            JOIN subjects s ON s.id = l.subject_id
            WHERE UPPER(l.subject_id) = UPPER(?) AND UPPER(l.code) = UPPER(?) AND l.active = 1
            """,
            (subject_id.strip(), lesson_code.strip()),
        ).fetchone()
        if l_row is None:
            raise ApiError(
                "NOT_FOUND",
                f"Không tìm thấy bài học '{subject_id}::{lesson_code}'.",
                status_code=404,
            )
        resolved_sid = l_row["subject_id"]
        resolved_lid = int(l_row["id"])
        if l_row["source_dir"]:
            dest = courses_root / l_row["source_dir"] / "materials"
        else:
            s_dir = l_row["subj_source_dir"] or sanitize_slug(resolved_sid, max_len=40)
            dest = courses_root / s_dir / sanitize_slug(l_row["code"], max_len=40) / "materials"
    else:
        raise ApiError("INVALID_INPUT", "scope phải thuộc global, subject hoặc lesson.", status_code=400)

    resolved_root = courses_root.resolve()
    resolved_dest = dest.resolve()
    if not resolved_dest.is_relative_to(resolved_root):
        raise ApiError("INVALID_INPUT", "Thư mục đích nằm ngoài phạm vi courses/.", status_code=400)
    if "_trash" in resolved_dest.relative_to(resolved_root).parts:
        raise ApiError("INVALID_INPUT", "Không được phép ghi trực tiếp vào thùng rác.", status_code=400)

    return resolved_dest, resolved_sid, resolved_lid


def _pick_unique_filename(dest_dir: Path, desired_name: str, existing_rel_paths: set[str], courses_root: Path) -> tuple[str, Path, bool]:
    """Return (final_name, abs_path, was_renamed) appending -2, -3 on disk or DB collision."""
    stem = Path(desired_name).stem
    ext = Path(desired_name).suffix
    candidate_name = desired_name
    suffix_num = 2
    renamed = False

    while True:
        abs_path = dest_dir / candidate_name
        rel_posix = abs_path.relative_to(courses_root.resolve()).as_posix()
        if not abs_path.exists() and rel_posix not in existing_rel_paths:
            return candidate_name, abs_path, renamed
        renamed = True
        suffix_str = f"-{suffix_num}"
        max_stem = max(1, 120 - len(ext) - len(suffix_str))
        candidate_name = f"{stem[:max_stem]}{suffix_str}{ext}"
        suffix_num += 1


def _get_resource_by_id(conn: Any, resource_id: int) -> dict[str, Any]:
    row = conn.execute(
        """
        SELECT r.*, s.title AS subject_title, l.code AS lesson_code, l.title AS lesson_title
        FROM resources r
        LEFT JOIN subjects s ON s.id = r.subject_id
        LEFT JOIN lessons l ON l.id = r.lesson_id
        WHERE r.id = ?
        """,
        (resource_id,),
    ).fetchone()
    if row is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)
    return _format_resource_row(row)


def query_library(
    *,
    scope: str | None = None,
    subject_id: str | None = None,
    lesson_code: str | None = None,
    lesson_key: str | None = None,
    with_parents: bool = False,
    kind: str | None = None,
    q: str | None = None,
    include_trashed: bool = False,
) -> dict[str, Any]:
    clauses = ["r.active = 1"]
    params: list[Any] = []

    if not include_trashed:
        clauses.append("r.trashed_at IS NULL")

    if kind:
        if kind not in ("markdown", "pdf", "image", "other"):
            raise ApiError("INVALID_INPUT", "kind phải thuộc markdown, pdf, image hoặc other.", status_code=400)
        clauses.append("r.kind = ?")
        params.append(kind)

    with get_connection() as conn:
        if lesson_key and lesson_key.strip():
            parts = [p.strip() for p in lesson_key.split("::")]
            if len(parts) != 2 or not parts[0] or not parts[1]:
                raise ApiError(
                    "INVALID_INPUT",
                    f'lesson_key không hợp lệ ("{lesson_key}"). Định dạng đúng: SUBJECT::CODE.',
                    status_code=400,
                )
            lk_sid, lk_code = parts[0], parts[1]
            l_row = conn.execute(
                "SELECT id, subject_id FROM lessons WHERE UPPER(subject_id) = UPPER(?) AND UPPER(code) = UPPER(?)",
                (lk_sid, lk_code),
            ).fetchone()
            if l_row is None:
                return {"resources": [], "counts": {"global": 0, "subject": 0, "lesson": 0}}
            if with_parents:
                clauses.append(
                    "((r.scope = 'lesson' AND r.lesson_id = ?) OR (r.scope = 'subject' AND r.subject_id = ?) OR r.scope = 'global')"
                )
                params.extend([int(l_row["id"]), l_row["subject_id"]])
            else:
                clauses.append("r.scope = 'lesson' AND r.lesson_id = ?")
                params.append(int(l_row["id"]))
        else:
            if scope:
                if scope not in ("global", "subject", "lesson"):
                    raise ApiError("INVALID_INPUT", "scope phải thuộc global, subject hoặc lesson.", status_code=400)
                clauses.append("r.scope = ?")
                params.append(scope)
            if subject_id:
                clauses.append("UPPER(r.subject_id) = UPPER(?)")
                params.append(subject_id.strip())
            if lesson_code:
                clauses.append("UPPER(l.code) = UPPER(?)")
                params.append(lesson_code.strip())

        where_sql = " AND ".join(clauses)
        order_sql = (
            "CASE r.scope WHEN 'lesson' THEN 1 WHEN 'subject' THEN 2 ELSE 3 END"
            if with_parents
            else "CASE r.scope WHEN 'global' THEN 1 WHEN 'subject' THEN 2 ELSE 3 END"
        )
        rows = conn.execute(
            f"""
            SELECT
              r.id, r.scope, r.subject_id, s.title AS subject_title,
              r.lesson_id, l.code AS lesson_code, l.title AS lesson_title,
              r.kind, r.title, r.display_title, r.origin, r.size_bytes, r.file_mtime,
              r.rel_path, r.is_default, r.trashed_at
            FROM resources r
            LEFT JOIN subjects s ON s.id = r.subject_id
            LEFT JOIN lessons l ON l.id = r.lesson_id
            WHERE {where_sql}
            ORDER BY {order_sql}, r.subject_id ASC, l.code ASC, r.is_default DESC, COALESCE(NULLIF(TRIM(r.display_title), ''), r.title) ASC
            """,
            params,
        ).fetchall()

        # Global active counts (non-trashed) for badges
        count_rows = conn.execute(
            """
            SELECT scope, COUNT(*) AS cnt
            FROM resources
            WHERE active = 1 AND trashed_at IS NULL
            GROUP BY scope
            """
        ).fetchall()

    counts = {"global": 0, "subject": 0, "lesson": 0}
    for cr in count_rows:
        if cr["scope"] in counts:
            counts[cr["scope"]] = int(cr["cnt"])

    items = [_format_resource_row(r) for r in rows]

    if q and q.strip():
        needle = _fold_vietnamese(q.strip())
        items = [
            it
            for it in items
            if needle in _fold_vietnamese(it["title"])
            or needle in _fold_vietnamese(it["raw_title"])
            or needle in _fold_vietnamese(it["rel_path"])
        ]

    return {"resources": items, "counts": counts}


def upload_library_files(
    *,
    files: list[tuple[str, BinaryIO]],
    scope: str,
    subject_id: str | None = None,
    lesson_code: str | None = None,
    title: str | None = None,
) -> dict[str, Any]:
    if not files:
        raise ApiError("INVALID_INPUT", "Vui lòng chọn ít nhất một tệp để tải lên.", status_code=400)

    settings = get_settings()
    courses_root = settings.drive_dir / "courses"
    courses_root.mkdir(parents=True, exist_ok=True)

    # Validate all streams first before writing anything
    validated: list[tuple[bytes, str, str]] = []
    remaining_batch = MAX_LIBRARY_BATCH_BYTES
    for orig_name, stream in files:
        data, clean_name, kind = read_and_validate_library_stream(
            stream, orig_name, remaining_batch_bytes=remaining_batch
        )
        remaining_batch -= len(data)
        validated.append((data, clean_name, kind))

    created_items: list[dict[str, Any]] = []
    single_title = title.strip() if isinstance(title, str) and title.strip() and len(validated) == 1 else None

    with begin_immediate() as conn:
        dest_dir, resolved_sid, resolved_lid = _resolve_scope_destination(
            conn, courses_root, scope=scope, subject_id=subject_id, lesson_code=lesson_code
        )
        existing_paths = {
            r["rel_path"] for r in conn.execute("SELECT rel_path FROM resources").fetchall()
        }

        for data, clean_name, kind in validated:
            final_name, abs_path, _renamed = _pick_unique_filename(
                dest_dir, clean_name, existing_paths, courses_root
            )
            rel_path = abs_path.relative_to(courses_root.resolve()).as_posix()
            try:
                write_bytes_atomic(abs_path, data)
            except OSError as exc:
                raise ApiError(
                    "INTERNAL",
                    f"Không ghi được tệp '{final_name}' vào thư viện ({exc}).",
                    status_code=500,
                ) from exc

            st = abs_path.stat()
            file_mtime = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            cur = conn.execute(
                """
                INSERT INTO resources (
                  scope, subject_id, lesson_id, kind, title, display_title, origin,
                  size_bytes, file_mtime, rel_path, is_default, active, trashed_at, trash_rel_path
                ) VALUES (?, ?, ?, ?, ?, ?, 'upload', ?, ?, ?, 0, 1, NULL, NULL)
                """,
                (
                    scope,
                    resolved_sid,
                    resolved_lid,
                    kind,
                    final_name,
                    single_title,
                    len(data),
                    file_mtime,
                    rel_path,
                ),
            )
            existing_paths.add(rel_path)
            created_items.append(_get_resource_by_id(conn, int(cur.lastrowid)))

    return {"items": created_items, "count": len(created_items)}


def create_library_note(
    *,
    scope: str,
    title: str,
    content_md: str,
    subject_id: str | None = None,
    lesson_code: str | None = None,
) -> dict[str, Any]:
    clean_title = title.strip()
    if not clean_title:
        raise ApiError("INVALID_INPUT", "Tiêu đề ghi chú không được để trống.", status_code=400)

    data = content_md.encode("utf-8")
    if len(data) > MAX_LIBRARY_NOTE_BYTES:
        raise ApiError("INVALID_INPUT", "Nội dung ghi chú Markdown vượt quá giới hạn 1 MB.", status_code=400)

    settings = get_settings()
    courses_root = settings.drive_dir / "courses"
    courses_root.mkdir(parents=True, exist_ok=True)
    desired_name = sanitize_library_filename(f"{clean_title}.md", forced_ext=".md")

    with begin_immediate() as conn:
        dest_dir, resolved_sid, resolved_lid = _resolve_scope_destination(
            conn, courses_root, scope=scope, subject_id=subject_id, lesson_code=lesson_code
        )
        existing_paths = {
            r["rel_path"] for r in conn.execute("SELECT rel_path FROM resources").fetchall()
        }
        final_name, abs_path, _renamed = _pick_unique_filename(
            dest_dir, desired_name, existing_paths, courses_root
        )
        rel_path = abs_path.relative_to(courses_root.resolve()).as_posix()
        try:
            write_bytes_atomic(abs_path, data)
        except OSError as exc:
            raise ApiError("INTERNAL", f"Không lưu được ghi chú vào thư viện ({exc}).", status_code=500) from exc

        st = abs_path.stat()
        file_mtime = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        cur = conn.execute(
            """
            INSERT INTO resources (
              scope, subject_id, lesson_id, kind, title, display_title, origin,
              size_bytes, file_mtime, rel_path, is_default, active, trashed_at, trash_rel_path
            ) VALUES (?, ?, ?, 'markdown', ?, ?, 'note', ?, ?, ?, 0, 1, NULL, NULL)
            """,
            (scope, resolved_sid, resolved_lid, final_name, clean_title, len(data), file_mtime, rel_path),
        )
        return _get_resource_by_id(conn, int(cur.lastrowid))


def patch_library_item(
    resource_id: int,
    *,
    display_title: str | None = None,
    has_display_title: bool = False,
    is_default: bool | None = None,
) -> dict[str, Any]:
    with begin_immediate() as conn:
        row = conn.execute("SELECT * FROM resources WHERE id = ?", (resource_id,)).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)
        if row["trashed_at"] is not None:
            raise ApiError(
                "CONFLICT",
                "Không thể sửa tài nguyên đang nằm trong thùng rác. Hãy khôi phục trước.",
                status_code=409,
            )

        if is_default is not None:
            if row["scope"] != "lesson" or row["lesson_id"] is None:
                raise ApiError(
                    "INVALID_INPUT",
                    "Chỉ tài nguyên thuộc tầng bài học (lesson) mới đặt được làm tài liệu mặc định.",
                    status_code=400,
                )
            if is_default:
                conn.execute(
                    "UPDATE resources SET is_default = 0 WHERE lesson_id = ? AND id != ?",
                    (row["lesson_id"], resource_id),
                )
            conn.execute(
                "UPDATE resources SET is_default = ? WHERE id = ?",
                (1 if is_default else 0, resource_id),
            )

        if has_display_title:
            cleaned = display_title.strip() if isinstance(display_title, str) and display_title.strip() else None
            if cleaned and len(cleaned) > 200:
                raise ApiError("INVALID_INPUT", "Tên hiển thị không được dài quá 200 ký tự.", status_code=400)
            conn.execute(
                "UPDATE resources SET display_title = ? WHERE id = ?",
                (cleaned, resource_id),
            )

        return _get_resource_by_id(conn, resource_id)


def soft_delete_library_item(resource_id: int) -> dict[str, Any]:
    settings = get_settings()
    courses_root = (settings.drive_dir / "courses").resolve()
    now_iso = utc_now_iso()
    ts_folder = datetime.now(settings.tz).strftime("%Y%m%d_%H%M%S")

    with begin_immediate() as conn:
        row = conn.execute("SELECT * FROM resources WHERE id = ?", (resource_id,)).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)
        if row["trashed_at"] is not None:
            raise ApiError("CONFLICT", "Tài nguyên này đã nằm trong thùng rác.", status_code=409)

        rel_path = row["rel_path"]
        src_abs = (courses_root / rel_path).resolve()
        if not src_abs.is_relative_to(courses_root):
            raise ApiError("INVALID_INPUT", "Đường dẫn tệp không hợp lệ.", status_code=400)

        trash_rel = f"_trash/{ts_folder}/{rel_path}"
        dst_abs = (courses_root / trash_rel).resolve()
        if not dst_abs.is_relative_to(courses_root):
            raise ApiError("INVALID_INPUT", "Đường dẫn thùng rác không hợp lệ.", status_code=400)

        if src_abs.is_file():
            try:
                dst_abs.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(src_abs), str(dst_abs))
            except OSError as exc:
                raise ApiError("INTERNAL", f"Không chuyển được tệp vào thùng rác ({exc}).", status_code=500) from exc

        conn.execute(
            """
            UPDATE resources
            SET trashed_at = ?, trash_rel_path = ?, is_default = 0
            WHERE id = ?
            """,
            (now_iso, trash_rel, resource_id),
        )

    return {
        "deleted": True,
        "id": resource_id,
        "trashed_at": now_iso,
        "trash_rel_path": trash_rel,
    }


def restore_library_item(resource_id: int) -> dict[str, Any]:
    settings = get_settings()
    courses_root = (settings.drive_dir / "courses").resolve()

    with begin_immediate() as conn:
        row = conn.execute("SELECT * FROM resources WHERE id = ?", (resource_id,)).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)
        if row["trashed_at"] is None or not row["trash_rel_path"]:
            raise ApiError("CONFLICT", "Tài nguyên này không nằm trong thùng rác.", status_code=409)

        trash_abs = (courses_root / row["trash_rel_path"]).resolve()
        orig_rel = row["rel_path"]
        orig_abs = (courses_root / orig_rel).resolve()
        if not trash_abs.is_relative_to(courses_root) or not orig_abs.is_relative_to(courses_root):
            raise ApiError("INVALID_INPUT", "Đường dẫn khôi phục không hợp lệ.", status_code=400)

        existing_paths = {
            r["rel_path"]
            for r in conn.execute("SELECT rel_path FROM resources WHERE id != ?", (resource_id,)).fetchall()
        }
        final_name, target_abs, renamed = _pick_unique_filename(
            orig_abs.parent, orig_abs.name, existing_paths, courses_root
        )
        final_rel = target_abs.relative_to(courses_root).as_posix()

        if trash_abs.is_file():
            try:
                target_abs.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(trash_abs), str(target_abs))
            except OSError as exc:
                raise ApiError("INTERNAL", f"Không khôi phục được tệp từ thùng rác ({exc}).", status_code=500) from exc

        new_title = final_name if renamed else row["title"]
        conn.execute(
            """
            UPDATE resources
            SET rel_path = ?, title = ?, trashed_at = NULL, trash_rel_path = NULL, active = 1
            WHERE id = ?
            """,
            (final_rel, new_title, resource_id),
        )
        restored_item = _get_resource_by_id(conn, resource_id)

    return {
        "restored": True,
        "renamed": renamed,
        "resource": restored_item,
    }
