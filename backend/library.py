"""Manageable 3-tier Library service (query, upload, notes, patch, soft-delete, restore)."""

from __future__ import annotations

import json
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
from backend.toc import (
    MAX_TOC_BYTES,
    count_toc_items,
    is_shared_manifest_filename,
    is_toc_filename,
    parse_and_validate_toc_input,
    parse_toc_json_field,
    resolve_tocs_for_scope,
    sidecar_path_for_file,
    validate_toc_file_data,
    write_toc_sidecar,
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
    toc_raw = row["toc_json"] if "toc_json" in row.keys() else None
    toc_rel = row["toc_rel_path"] if "toc_rel_path" in row.keys() else None
    parsed_toc = parse_toc_json_field(toc_raw)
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
        "has_toc": parsed_toc is not None,
        "toc_items_count": count_toc_items(parsed_toc),
        "toc_rel_path": toc_rel,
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
              r.rel_path, r.is_default, r.trashed_at, r.toc_json, r.toc_rel_path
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

    # Validate all streams first before writing anything (separate regular resources vs TOC JSON sidecars)
    validated: list[tuple[bytes, str, str]] = []
    validated_tocs: list[tuple[bytes, str]] = []
    remaining_batch = MAX_LIBRARY_BATCH_BYTES
    for orig_name, stream in files:
        if is_toc_filename(orig_name):
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk = stream.read(64 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_TOC_BYTES:
                    raise ApiError("INVALID_INPUT", f"Tệp mục lục '{orig_name}' vượt quá giới hạn 1 MB.", status_code=400)
                if total > remaining_batch:
                    raise ApiError("INVALID_INPUT", "Tổng dung lượng đợt tải lên vượt quá giới hạn 200 MB.", status_code=400)
                chunks.append(chunk)
            toc_bytes = b"".join(chunks)
            remaining_batch -= len(toc_bytes)
            try:
                raw_obj = json.loads(toc_bytes.decode("utf-8"))
            except Exception as exc:
                raise ApiError("INVALID_INPUT", f"Tệp mục lục '{orig_name}' không phải JSON UTF-8 hợp lệ: {exc}", status_code=400) from exc
            val = validate_toc_file_data(raw_obj)
            if not val["valid"]:
                raise ApiError("INVALID_INPUT", f"Tệp mục lục '{orig_name}' không hợp lệ: {'; '.join(val['errors'])}", status_code=400)
            clean_toc_name = sanitize_library_filename(orig_name, forced_ext=".json")
            # Preserve exact `.toc.json` or `toc.json`/`_toc.json` naming
            if orig_name.strip().lower() in ("toc.json", "_toc.json"):
                clean_toc_name = orig_name.strip().lower()
            validated_tocs.append((toc_bytes, clean_toc_name))
        else:
            data, clean_name, kind = read_and_validate_library_stream(
                stream, orig_name, remaining_batch_bytes=remaining_batch
            )
            remaining_batch -= len(data)
            validated.append((data, clean_name, kind))

    created_items: list[dict[str, Any]] = []
    created_ids: list[int] = []
    saved_toc_paths: list[str] = []
    tocs_linked = 0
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
            created_ids.append(int(cur.lastrowid))

        # Write uploaded TOC sidecars / manifests and immediately link matched resources in scope
        if validated_tocs:
            dest_dir.mkdir(parents=True, exist_ok=True)
            for toc_bytes, clean_toc_name in validated_tocs:
                toc_abs = dest_dir / clean_toc_name
                try:
                    write_bytes_atomic(toc_abs, toc_bytes)
                except OSError as exc:
                    raise ApiError("INTERNAL", f"Không ghi được tệp mục lục '{clean_toc_name}' ({exc}).", status_code=500) from exc
                saved_toc_paths.append(toc_abs.resolve().relative_to(courses_root.resolve()).as_posix())

            tocs_linked = _relink_scope_tocs_in_tx(
                conn,
                courses_root=courses_root,
                dest_dir=dest_dir,
                scope=scope,
                subject_id=resolved_sid,
                lesson_id=resolved_lid,
            )

        for rid in created_ids:
            created_items.append(_get_resource_by_id(conn, rid))

    return {
        "items": created_items,
        "count": len(created_items),
        "tocs_saved": len(saved_toc_paths),
        "tocs_linked": tocs_linked,
    }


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

        # Move dedicated *.toc.json sidecar into trash alongside its resource (never touch shared toc.json)
        toc_rel = row["toc_rel_path"] if "toc_rel_path" in row.keys() else None
        if toc_rel and not is_shared_manifest_filename(Path(toc_rel).name):
            toc_src = (courses_root / toc_rel).resolve()
            toc_dst = (courses_root / f"_trash/{ts_folder}/{toc_rel}").resolve()
            if toc_src.is_relative_to(courses_root) and toc_dst.is_relative_to(courses_root) and toc_src.is_file():
                try:
                    toc_dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(toc_src), str(toc_dst))
                except OSError:
                    pass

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

        # Restore dedicated sidecar TOC if it was moved to trash alongside the resource
        toc_rel = row["toc_rel_path"] if "toc_rel_path" in row.keys() else None
        if toc_rel and not is_shared_manifest_filename(Path(toc_rel).name):
            trash_parts = Path(row["trash_rel_path"]).parts
            if len(trash_parts) >= 2 and trash_parts[0] == "_trash":
                ts_dir = trash_parts[1]
                toc_trash_abs = (courses_root / "_trash" / ts_dir / toc_rel).resolve()
                toc_orig_abs = (courses_root / toc_rel).resolve()
                if (
                    toc_trash_abs.is_relative_to(courses_root)
                    and toc_orig_abs.is_relative_to(courses_root)
                    and toc_trash_abs.is_file()
                    and not toc_orig_abs.exists()
                ):
                    try:
                        toc_orig_abs.parent.mkdir(parents=True, exist_ok=True)
                        shutil.move(str(toc_trash_abs), str(toc_orig_abs))
                    except OSError:
                        pass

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


def _relink_scope_tocs_in_tx(
    conn: Any,
    *,
    courses_root: Path,
    dest_dir: Path,
    scope: str,
    subject_id: str | None,
    lesson_id: int | None,
) -> int:
    """Re-scan TOC files inside a scope directory and link matched resources/lectures in DB."""
    courses_resolved = courses_root.resolve()
    scope_dirs = [dest_dir]
    if scope == "lesson" and dest_dir.name == "materials":
        scope_dirs.insert(0, dest_dir.parent)

    if scope == "global":
        rows = conn.execute(
            "SELECT id, rel_path FROM resources WHERE active = 1 AND trashed_at IS NULL AND scope = 'global'"
        ).fetchall()
    elif scope == "subject":
        rows = conn.execute(
            "SELECT id, rel_path FROM resources WHERE active = 1 AND trashed_at IS NULL AND scope = 'subject' AND subject_id = ?",
            (subject_id,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, rel_path FROM resources WHERE active = 1 AND trashed_at IS NULL AND scope = 'lesson' AND lesson_id = ?",
            (lesson_id,),
        ).fetchall()

    candidate_paths: list[Path] = []
    rel_to_id: dict[str, int] = {}
    for r in rows:
        p = (courses_resolved / r["rel_path"]).resolve()
        if p.is_relative_to(courses_resolved) and p.is_file():
            candidate_paths.append(p)
            rel_to_id[r["rel_path"]] = int(r["id"])

    lecture_rel: str | None = None
    if scope == "lesson" and lesson_id is not None:
        l_row = conn.execute("SELECT source_dir FROM lessons WHERE id = ?", (lesson_id,)).fetchone()
        if l_row and l_row["source_dir"]:
            lec_abs = (courses_resolved / l_row["source_dir"] / "lecture.md").resolve()
            if lec_abs.is_relative_to(courses_resolved) and lec_abs.is_file():
                lecture_rel = lec_abs.relative_to(courses_resolved).as_posix()
                if lecture_rel not in rel_to_id:
                    candidate_paths.append(lec_abs)

    matched, _errs, _warns = resolve_tocs_for_scope(scope_dirs, candidate_paths, courses_resolved)
    linked = 0
    for rel_path, (toc_dict, toc_rel) in matched.items():
        toc_json_str = json.dumps(toc_dict, ensure_ascii=False)
        if rel_path in rel_to_id:
            conn.execute(
                "UPDATE resources SET toc_json = ?, toc_rel_path = ? WHERE id = ?",
                (toc_json_str, toc_rel, rel_to_id[rel_path]),
            )
            linked += 1
        if lecture_rel and rel_path == lecture_rel and lesson_id is not None:
            conn.execute(
                "UPDATE lessons SET lecture_toc_json = ?, lecture_toc_rel_path = ?, updated_at = ? WHERE id = ?",
                (toc_json_str, toc_rel, utc_now_iso(), lesson_id),
            )
            if rel_path not in rel_to_id:
                linked += 1
    return linked


def get_resource_toc(resource_id: int) -> dict[str, Any]:
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT r.id, r.rel_path, r.kind, r.title, r.display_title, r.toc_json, r.toc_rel_path
            FROM resources r
            WHERE r.id = ? AND r.active = 1 AND r.trashed_at IS NULL
            """,
            (resource_id,),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)

    disp = row["display_title"]
    eff_title = disp.strip() if isinstance(disp, str) and disp.strip() else row["title"]
    toc_obj = parse_toc_json_field(row["toc_json"])
    return {
        "resource_id": int(row["id"]),
        "rel_path": row["rel_path"],
        "title": eff_title,
        "kind": row["kind"],
        "has_toc": toc_obj is not None,
        "toc_items_count": count_toc_items(toc_obj),
        "toc_rel_path": row["toc_rel_path"],
        "toc": toc_obj,
    }


def save_resource_toc(
    resource_id: int,
    *,
    toc: Any = None,
    raw_json: str | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    courses_root = (settings.drive_dir / "courses").resolve()

    with begin_immediate() as conn:
        row = conn.execute(
            "SELECT id, rel_path, kind, title, display_title, lesson_id, trashed_at FROM resources WHERE id = ? AND active = 1",
            (resource_id,),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)
        if row["trashed_at"] is not None:
            raise ApiError("CONFLICT", "Không thể cập nhật mục lục cho tài nguyên đang trong thùng rác.", status_code=409)

        disp = row["display_title"]
        eff_title = disp.strip() if isinstance(disp, str) and disp.strip() else row["title"]
        normalized = parse_and_validate_toc_input(toc=toc, raw_json=raw_json, fallback_title=eff_title)

        res_abs = (courses_root / row["rel_path"]).resolve()
        if not res_abs.is_relative_to(courses_root):
            raise ApiError("INVALID_INPUT", "Đường dẫn tài nguyên không hợp lệ.", status_code=400)

        normalized["target"] = res_abs.name
        toc_abs = sidecar_path_for_file(res_abs).resolve()
        if not toc_abs.is_relative_to(courses_root):
            raise ApiError("INVALID_INPUT", "Đường dẫn tệp mục lục không hợp lệ.", status_code=400)

        try:
            write_toc_sidecar(toc_abs, normalized)
        except OSError as exc:
            raise ApiError("INTERNAL", f"Không ghi được tệp mục lục JSON ({exc}).", status_code=500) from exc

        toc_rel = toc_abs.relative_to(courses_root).as_posix()
        toc_json_str = json.dumps(normalized, ensure_ascii=False)
        conn.execute(
            "UPDATE resources SET toc_json = ?, toc_rel_path = ? WHERE id = ?",
            (toc_json_str, toc_rel, resource_id),
        )

        # If this resource is the lesson's lecture.md, keep lessons.lecture_toc_json in sync
        if row["lesson_id"] is not None and res_abs.name.lower() == "lecture.md":
            conn.execute(
                "UPDATE lessons SET lecture_toc_json = ?, lecture_toc_rel_path = ?, updated_at = ? WHERE id = ?",
                (toc_json_str, toc_rel, utc_now_iso(), int(row["lesson_id"])),
            )

    return {
        "resource_id": resource_id,
        "rel_path": row["rel_path"],
        "title": eff_title,
        "kind": row["kind"],
        "has_toc": True,
        "toc_items_count": count_toc_items(normalized),
        "toc_rel_path": toc_rel,
        "toc": normalized,
    }


def delete_resource_toc(resource_id: int) -> dict[str, Any]:
    settings = get_settings()
    courses_root = (settings.drive_dir / "courses").resolve()

    with begin_immediate() as conn:
        row = conn.execute(
            "SELECT id, rel_path, lesson_id, toc_rel_path FROM resources WHERE id = ? AND active = 1",
            (resource_id,),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy tài nguyên #{resource_id}.", status_code=404)

        toc_rel = row["toc_rel_path"]
        removed_file = False
        if toc_rel and not is_shared_manifest_filename(Path(toc_rel).name):
            toc_abs = (courses_root / toc_rel).resolve()
            if toc_abs.is_relative_to(courses_root) and toc_abs.is_file():
                try:
                    toc_abs.unlink()
                    removed_file = True
                except OSError as exc:
                    raise ApiError("INTERNAL", f"Không xóa được tệp mục lục ({exc}).", status_code=500) from exc

        conn.execute(
            "UPDATE resources SET toc_json = NULL, toc_rel_path = NULL WHERE id = ?",
            (resource_id,),
        )
        if row["lesson_id"] is not None and Path(row["rel_path"]).name.lower() == "lecture.md":
            conn.execute(
                "UPDATE lessons SET lecture_toc_json = NULL, lecture_toc_rel_path = NULL, updated_at = ? WHERE id = ?",
                (utc_now_iso(), int(row["lesson_id"])),
            )

    return {"deleted": True, "resource_id": resource_id, "removed_file": removed_file}


def get_lesson_lecture_toc(subject_id: str, code: str) -> dict[str, Any]:
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT id, subject_id, code, title, lecture_toc_json, lecture_toc_rel_path
            FROM lessons
            WHERE UPPER(subject_id) = UPPER(?) AND UPPER(code) = UPPER(?) AND active = 1
            """,
            (subject_id.strip(), code.strip()),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy bài học '{subject_id}::{code}'.", status_code=404)

    toc_obj = parse_toc_json_field(row["lecture_toc_json"])
    return {
        "lesson_key": f"{row['subject_id']}::{row['code']}",
        "title": row["title"],
        "has_toc": toc_obj is not None,
        "toc_items_count": count_toc_items(toc_obj),
        "toc_rel_path": row["lecture_toc_rel_path"],
        "toc": toc_obj,
    }


def save_lesson_lecture_toc(
    subject_id: str,
    code: str,
    *,
    toc: Any = None,
    raw_json: str | None = None,
) -> dict[str, Any]:
    settings = get_settings()
    courses_root = (settings.drive_dir / "courses").resolve()

    with begin_immediate() as conn:
        row = conn.execute(
            """
            SELECT id, subject_id, code, title, source_dir
            FROM lessons
            WHERE UPPER(subject_id) = UPPER(?) AND UPPER(code) = UPPER(?) AND active = 1
            """,
            (subject_id.strip(), code.strip()),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy bài học '{subject_id}::{code}'.", status_code=404)

        normalized = parse_and_validate_toc_input(toc=toc, raw_json=raw_json, fallback_title=row["title"])
        normalized["target"] = "lecture.md"

        source_dir = row["source_dir"]
        if not source_dir:
            raise ApiError("INVALID_INPUT", "Bài học không có thư mục nguồn trên courses/.", status_code=400)

        lesson_abs = (courses_root / source_dir).resolve()
        toc_abs = (lesson_abs / "lecture.toc.json").resolve()
        if not toc_abs.is_relative_to(courses_root):
            raise ApiError("INVALID_INPUT", "Đường dẫn tệp mục lục bài giảng không hợp lệ.", status_code=400)

        try:
            write_toc_sidecar(toc_abs, normalized)
        except OSError as exc:
            raise ApiError("INTERNAL", f"Không ghi được tệp mục lục bài giảng ({exc}).", status_code=500) from exc

        toc_rel = toc_abs.relative_to(courses_root).as_posix()
        toc_json_str = json.dumps(normalized, ensure_ascii=False)
        conn.execute(
            "UPDATE lessons SET lecture_toc_json = ?, lecture_toc_rel_path = ?, updated_at = ? WHERE id = ?",
            (toc_json_str, toc_rel, utc_now_iso(), int(row["id"])),
        )

        lecture_rel = (lesson_abs / "lecture.md").relative_to(courses_root).as_posix()
        conn.execute(
            "UPDATE resources SET toc_json = ?, toc_rel_path = ? WHERE lesson_id = ? AND rel_path = ?",
            (toc_json_str, toc_rel, int(row["id"]), lecture_rel),
        )

    return {
        "lesson_key": f"{row['subject_id']}::{row['code']}",
        "title": row["title"],
        "has_toc": True,
        "toc_items_count": count_toc_items(normalized),
        "toc_rel_path": toc_rel,
        "toc": normalized,
    }


def delete_lesson_lecture_toc(subject_id: str, code: str) -> dict[str, Any]:
    settings = get_settings()
    courses_root = (settings.drive_dir / "courses").resolve()

    with begin_immediate() as conn:
        row = conn.execute(
            """
            SELECT id, subject_id, code, source_dir, lecture_toc_rel_path
            FROM lessons
            WHERE UPPER(subject_id) = UPPER(?) AND UPPER(code) = UPPER(?) AND active = 1
            """,
            (subject_id.strip(), code.strip()),
        ).fetchone()
        if row is None:
            raise ApiError("NOT_FOUND", f"Không tìm thấy bài học '{subject_id}::{code}'.", status_code=404)

        toc_rel = row["lecture_toc_rel_path"]
        removed_file = False
        if toc_rel and not is_shared_manifest_filename(Path(toc_rel).name):
            toc_abs = (courses_root / toc_rel).resolve()
            if toc_abs.is_relative_to(courses_root) and toc_abs.is_file():
                try:
                    toc_abs.unlink()
                    removed_file = True
                except OSError as exc:
                    raise ApiError("INTERNAL", f"Không xóa được tệp mục lục bài giảng ({exc}).", status_code=500) from exc

        conn.execute(
            "UPDATE lessons SET lecture_toc_json = NULL, lecture_toc_rel_path = NULL, updated_at = ? WHERE id = ?",
            (utc_now_iso(), int(row["id"])),
        )
        if row["source_dir"]:
            lecture_rel = ((courses_root / row["source_dir"]) / "lecture.md").resolve().relative_to(courses_root).as_posix()
            conn.execute(
                "UPDATE resources SET toc_json = NULL, toc_rel_path = NULL WHERE lesson_id = ? AND rel_path = ?",
                (int(row["id"]), lecture_rel),
            )

    return {
        "deleted": True,
        "lesson_key": f"{row['subject_id']}::{row['code']}",
        "removed_file": removed_file,
    }
