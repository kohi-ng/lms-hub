"""Writeboard (.pnote v2) storage, optimistic locking, and atomic PNG page replacement."""

from __future__ import annotations

import copy
import json
import math
from typing import Any, BinaryIO

from backend.config import get_settings
from backend.db import begin_immediate, get_connection, utc_now_iso
from backend.errors import ApiError
from backend.export import attachments_dir_rel_path, sanitize_slug
from backend.files import read_and_validate_png_stream, write_bytes_atomic

MAX_BOARD_DOC_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_BOARD_PAGES = 20
MAX_POINTS_PER_STROKE = 50000
VALID_PNOTE_KINDS = {
    "stroke",
    "line",
    "arrow",
    "rect",
    "ellipse",
    "text",
    "image",
    "ruler",
    "protractor",
}
TWO_POINT_KINDS = {"line", "arrow", "rect", "ellipse", "ruler", "image"}


def _is_finite_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _file_url(rel_path: str) -> str:
    return f"api/files/{rel_path.lstrip('/')}"


def validate_pnote_doc(doc: Any) -> tuple[dict[str, Any], str, int, int]:
    """Validate a .pnote v2 JSON object and return (normalized_doc, doc_json, pages_count, items_count)."""
    if not isinstance(doc, dict):
        raise ApiError("INVALID_INPUT", "Tài liệu bảng viết phải là một đối tượng JSON.", status_code=400)

    ver = doc.get("version")
    if isinstance(ver, bool) or ver != 2:
        raise ApiError("INVALID_INPUT", "Tài liệu bảng viết phải có version = 2.", status_code=400)

    pages = doc.get("pages")
    if not isinstance(pages, list) or len(pages) < 1 or len(pages) > MAX_BOARD_PAGES:
        raise ApiError(
            "INVALID_INPUT",
            f"Bảng viết phải có từ 1 đến {MAX_BOARD_PAGES} trang.",
            status_code=400,
        )

    items_count = 0
    for p_idx, page in enumerate(pages):
        if not isinstance(page, dict):
            raise ApiError("INVALID_INPUT", f"Trang {p_idx + 1} của bảng viết không hợp lệ.", status_code=400)
        items = page.get("items")
        if not isinstance(items, list):
            raise ApiError("INVALID_INPUT", f"Trang {p_idx + 1} thiếu danh sách items[].", status_code=400)

        for it_idx, item in enumerate(items):
            if not isinstance(item, dict):
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx} phải là đối tượng JSON.",
                    status_code=400,
                )
            k = item.get("k")
            if k not in VALID_PNOTE_KINDS:
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx}: loại k='{k}' không thuộc 9 loại hợp lệ.",
                    status_code=400,
                )
            pts = item.get("p")
            if not isinstance(pts, list) or len(pts) < 1:
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx} ({k}): thiếu mảng điểm p[].",
                    status_code=400,
                )
            if k == "stroke" and len(pts) > MAX_POINTS_PER_STROKE:
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx}: nét vẽ vượt quá giới hạn số điểm cho phép.",
                    status_code=400,
                )
            elif k in TWO_POINT_KINDS and len(pts) != 2:
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx} ({k}): yêu cầu đúng 2 điểm trong p[].",
                    status_code=400,
                )
            elif k == "protractor" and len(pts) not in (2, 3):
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx} (protractor): yêu cầu 2 hoặc 3 điểm trong p[].",
                    status_code=400,
                )
            elif k == "text" and len(pts) != 1:
                raise ApiError(
                    "INVALID_INPUT",
                    f"Trang {p_idx + 1}, mục {it_idx} (text): yêu cầu đúng 1 điểm trong p[].",
                    status_code=400,
                )

            for pt in pts:
                if (
                    not isinstance(pt, list)
                    or len(pt) != 3
                    or not (_is_finite_num(pt[0]) and _is_finite_num(pt[1]) and _is_finite_num(pt[2]))
                ):
                    raise ApiError(
                        "INVALID_INPUT",
                        f"Trang {p_idx + 1}, mục {it_idx}: mỗi điểm phải có dạng [x, y, pressure] là số hợp lệ.",
                        status_code=400,
                    )
            items_count += 1

    normalized = copy.deepcopy(doc)
    raw_current = normalized.get("current", 0)
    if isinstance(raw_current, bool) or not isinstance(raw_current, (int, float)) or not math.isfinite(raw_current):
        current = 0
    else:
        current = max(0, min(int(raw_current), len(pages) - 1))
    normalized["current"] = current

    doc_json = json.dumps(normalized, ensure_ascii=False, separators=(",", ":"))
    if len(doc_json.encode("utf-8")) > MAX_BOARD_DOC_BYTES:
        raise ApiError(
            "INVALID_INPUT",
            "Dung lượng tài liệu bảng viết vượt quá giới hạn 5 MB.",
            status_code=400,
        )

    return normalized, doc_json, len(pages), items_count


def _get_attempt_answer_for_board(conn: Any, attempt_id: int, qid: str) -> tuple[Any, Any]:
    att = conn.execute(
        """
        SELECT a.*, l.subject_id
        FROM attempts a
        JOIN lessons l ON l.id = a.lesson_id
        WHERE a.id = ?
        """,
        (attempt_id,),
    ).fetchone()
    if att is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy lượt làm #{attempt_id}.", status_code=404)

    ans = conn.execute(
        """
        SELECT ans.*, q.qid, q.type AS question_type
        FROM answers ans
        JOIN questions q ON q.id = ans.question_id
        WHERE ans.attempt_id = ? AND q.qid = ?
        """,
        (attempt_id, qid),
    ).fetchone()
    if ans is None:
        raise ApiError("NOT_FOUND", f"Không tìm thấy câu '{qid}' trong lượt làm #{attempt_id}.", status_code=404)
    if ans["question_type"] not in ("constructed", "lab"):
        raise ApiError(
            "INVALID_INPUT",
            f"Câu {qid} không phải câu tự luận/thực hành nên không hỗ trợ bảng viết.",
            status_code=400,
        )
    return att, ans


def get_board(*, attempt_id: int, qid: str) -> dict[str, Any]:
    with get_connection() as conn:
        _att, ans = _get_attempt_answer_for_board(conn, attempt_id, qid)
        row = conn.execute("SELECT * FROM boards WHERE answer_id = ?", (ans["id"],)).fetchone()
        if row is None:
            return {
                "exists": False,
                "rev": 0,
                "images_rev": 0,
                "pages": 0,
                "items_count": 0,
                "updated_at": None,
                "doc": None,
            }
        return {
            "exists": True,
            "rev": int(row["rev"]),
            "images_rev": int(row["images_rev"]),
            "pages": int(row["pages"]),
            "items_count": int(row["items_count"]),
            "updated_at": row["updated_at"],
            "doc": json.loads(row["doc_json"]),
        }


def put_board(*, attempt_id: int, qid: str, base_rev: int, doc: dict[str, Any]) -> dict[str, Any]:
    _normalized, doc_json, pages_count, items_count = validate_pnote_doc(doc)
    now = utc_now_iso()

    with begin_immediate() as conn:
        att, ans = _get_attempt_answer_for_board(conn, attempt_id, qid)
        if att["status"] != "in_progress":
            raise ApiError(
                "CONFLICT",
                "Lượt làm đã nộp nên không thể chỉnh sửa bảng viết.",
                status_code=409,
            )

        existing = conn.execute("SELECT * FROM boards WHERE answer_id = ?", (ans["id"],)).fetchone()
        current_rev = int(existing["rev"]) if existing is not None else 0

        if int(base_rev) != current_rev:
            server_payload = {
                "rev": current_rev,
                "updated_at": existing["updated_at"] if existing is not None else None,
                "doc": json.loads(existing["doc_json"]) if existing is not None else None,
            }
            raise ApiError(
                "CONFLICT",
                f"Bảng viết đã thay đổi trên thiết bị khác (rev hiện tại: {current_rev}, bản gửi lên: {base_rev}).",
                status_code=409,
                extra={"server": server_payload},
            )

        new_rev = current_rev + 1
        if existing is None:
            conn.execute(
                """
                INSERT INTO boards (answer_id, doc_json, rev, images_rev, pages, items_count, updated_at, created_at)
                VALUES (?, ?, ?, 0, ?, ?, ?, ?)
                """,
                (ans["id"], doc_json, new_rev, pages_count, items_count, now, now),
            )
            images_rev = 0
        else:
            conn.execute(
                """
                UPDATE boards
                SET doc_json = ?, rev = ?, pages = ?, items_count = ?, updated_at = ?
                WHERE answer_id = ?
                """,
                (doc_json, new_rev, pages_count, items_count, now, ans["id"]),
            )
            images_rev = int(existing["images_rev"])

        if items_count > 0 and ans["grade_status"] == "unanswered":
            conn.execute(
                "UPDATE answers SET grade_status = 'answered' WHERE id = ?",
                (ans["id"],),
            )

        return {
            "rev": new_rev,
            "images_rev": images_rev,
            "pages": pages_count,
            "items_count": items_count,
            "updated_at": now,
        }


def upload_board_images(
    *,
    attempt_id: int,
    qid: str,
    rev: int,
    page_count: int,
    page_streams: list[BinaryIO],
) -> dict[str, Any]:
    if page_count < 1 or page_count > MAX_BOARD_PAGES:
        raise ApiError(
            "INVALID_INPUT",
            f"Số trang ảnh bảng viết phải từ 1 đến {MAX_BOARD_PAGES}.",
            status_code=400,
        )
    if len(page_streams) != page_count:
        raise ApiError(
            "INVALID_INPUT",
            f"Thiếu tệp ảnh trang bảng viết (cần {page_count}, nhận {len(page_streams)}).",
            status_code=400,
        )

    # Validate all PNGs before modifying disk or DB
    png_blobs = [
        read_and_validate_png_stream(stream, label=f"trang {idx}")
        for idx, stream in enumerate(page_streams, start=1)
    ]

    settings = get_settings()
    now = utc_now_iso()
    stale_files_to_remove: list[str] = []

    with begin_immediate() as conn:
        att, ans = _get_attempt_answer_for_board(conn, attempt_id, qid)
        if att["status"] != "in_progress":
            raise ApiError(
                "CONFLICT",
                "Lượt làm đã nộp nên không thể cập nhật ảnh bảng viết.",
                status_code=409,
            )

        board = conn.execute("SELECT * FROM boards WHERE answer_id = ?", (ans["id"],)).fetchone()
        if board is None:
            raise ApiError("NOT_FOUND", f"Câu {qid} chưa có dữ liệu bảng viết để xuất ảnh.", status_code=404)
        if int(rev) <= 0 or int(rev) > int(board["rev"]):
            raise ApiError(
                "INVALID_INPUT",
                f"Giá trị rev ({rev}) không hợp lệ so với bản bảng viết hiện tại ({board['rev']}).",
                status_code=400,
            )

        safe_subject = sanitize_slug(att["subject_id"], max_len=32, fallback="SUBJECT")
        safe_qid = sanitize_slug(qid, max_len=24, fallback="Q")
        if att["export_path"]:
            folder_rel = attachments_dir_rel_path(att["export_path"])
        else:
            folder_rel = f"submissions/{safe_subject}/draft_attempt_{attempt_id}"

        old_rows = conn.execute(
            "SELECT id, filename, rel_path FROM attachments WHERE answer_id = ? AND source = 'board'",
            (ans["id"],),
        ).fetchall()

        new_rel_paths: set[str] = set()
        new_records: list[tuple[str, str, int, int]] = []
        for idx, blob in enumerate(png_blobs, start=1):
            fname = f"{safe_qid}_board_p{idx}.png"
            rel_path = f"{folder_rel}/{fname}"
            abs_path = settings.drive_dir / rel_path
            try:
                write_bytes_atomic(abs_path, blob)
            except OSError as exc:
                raise ApiError(
                    "INTERNAL",
                    f"Không ghi được ảnh bảng viết trang {idx} ({exc}).",
                    status_code=500,
                ) from exc
            new_rel_paths.add(rel_path)
            new_records.append((fname, rel_path, len(blob), idx))

        for old in old_rows:
            if old["rel_path"] not in new_rel_paths:
                stale_files_to_remove.append(old["rel_path"])

        conn.execute(
            "DELETE FROM attachments WHERE answer_id = ? AND source = 'board'",
            (ans["id"],),
        )

        created_attachments: list[dict[str, Any]] = []
        for fname, rel_path, size_bytes, page_no in new_records:
            cur = conn.execute(
                """
                INSERT INTO attachments (answer_id, filename, mime, rel_path, size_bytes, created_at, source, page_no)
                VALUES (?, ?, 'image/png', ?, ?, ?, 'board', ?)
                """,
                (ans["id"], fname, rel_path, size_bytes, now, page_no),
            )
            created_attachments.append(
                {
                    "id": int(cur.lastrowid),
                    "filename": fname,
                    "mime": "image/png",
                    "rel_path": rel_path,
                    "url": _file_url(rel_path),
                    "size_bytes": size_bytes,
                    "created_at": now,
                    "source": "board",
                    "page_no": page_no,
                }
            )

        conn.execute(
            "UPDATE boards SET images_rev = ? WHERE answer_id = ?",
            (int(rev), ans["id"]),
        )
        if ans["grade_status"] == "unanswered":
            conn.execute("UPDATE answers SET grade_status = 'answered' WHERE id = ?", (ans["id"],))

    # Best-effort remove obsolete page PNGs after DB commit
    for old_rel in stale_files_to_remove:
        try:
            old_abs = settings.drive_dir / old_rel
            if old_abs.is_file():
                old_abs.unlink()
        except OSError:
            pass

    return {
        "rev": int(rev),
        "images_rev": int(rev),
        "count": len(created_attachments),
        "attachments": created_attachments,
    }
