"""Safe attachment/library validation (magic bytes, size/count limits, atomic writes) and file serving."""

from __future__ import annotations

import os
import re
import secrets
from pathlib import Path
from typing import BinaryIO

from backend.errors import ApiError

MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024  # 8 MB
MAX_ATTACHMENTS_PER_ANSWER = 6

MAX_LIBRARY_FILE_BYTES = 25 * 1024 * 1024  # 25 MB per file
MAX_LIBRARY_BATCH_BYTES = 200 * 1024 * 1024  # 200 MB per upload request
MAX_LIBRARY_NOTE_BYTES = 1 * 1024 * 1024  # 1 MB per markdown note

ALLOWED_LIBRARY_EXTENSIONS = {".md", ".txt", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif"}

ALLOWED_SERVE_EXTENSIONS = {
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
}

BLOCKED_FILENAMES = {"lesson.json", "subject.json"}
UNSAFE_FILENAME_CHARS_RE = re.compile(r'[/\\:*?"<>|\x00-\x1f\x7f]+')
MULTI_SPACE_RE = re.compile(r"\s+")


def detect_image_magic(header: bytes) -> tuple[str, str] | None:
    """Inspect magic bytes and return (mime, extension) for PNG, JPEG, or WebP."""
    if len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n":
        return ("image/png", ".png")
    if len(header) >= 3 and header[:3] == b"\xff\xd8\xff":
        return ("image/jpeg", ".jpg")
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return ("image/webp", ".webp")
    return None


def detect_library_binary_magic(header: bytes) -> str | None:
    """Return canonical kind ('pdf', 'png', 'jpg', 'webp', 'gif') from magic bytes."""
    if len(header) >= 5 and header[:5] == b"%PDF-":
        return "pdf"
    if len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if len(header) >= 3 and header[:3] == b"\xff\xd8\xff":
        return "jpg"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return "webp"
    if len(header) >= 6 and header[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    return None


def read_and_validate_image_stream(stream: BinaryIO) -> tuple[bytes, str, str]:
    """Read upload stream in chunks, enforcing 8 MB limit and PNG/JPEG/WebP magic bytes."""
    chunks: list[bytes] = []
    total = 0
    chunk_size = 64 * 1024
    while True:
        chunk = stream.read(chunk_size)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_ATTACHMENT_BYTES:
            raise ApiError(
                "INVALID_INPUT",
                "Ảnh tải lên vượt quá giới hạn 8 MB. Vui lòng nén hoặc chụp ảnh nhẹ hơn.",
                status_code=400,
            )
        chunks.append(chunk)

    data = b"".join(chunks)
    if not data:
        raise ApiError("INVALID_INPUT", "Tệp ảnh đang rỗng.", status_code=400)

    detected = detect_image_magic(data[:16])
    if detected is None:
        raise ApiError(
            "INVALID_INPUT",
            "Định dạng tệp không hợp lệ: chỉ chấp nhận ảnh PNG, JPEG hoặc WebP thật (kiểm tra magic bytes).",
            status_code=400,
        )

    mime, ext = detected
    return data, mime, ext


def read_and_validate_png_stream(stream: BinaryIO, *, label: str = "trang bảng viết") -> bytes:
    """Read and strictly validate a PNG stream (<= 8 MB, PNG magic bytes)."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = stream.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_ATTACHMENT_BYTES:
            raise ApiError(
                "INVALID_INPUT",
                f"Ảnh {label} vượt quá giới hạn 8 MB.",
                status_code=400,
            )
        chunks.append(chunk)

    data = b"".join(chunks)
    if len(data) < 8 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ApiError(
            "INVALID_INPUT",
            f"Tệp {label} không phải ảnh PNG hợp lệ.",
            status_code=400,
        )
    return data


def sanitize_library_filename(raw_name: str, forced_ext: str | None = None, max_len: int = 120) -> str:
    """Keep Vietnamese letters, strip forbidden path/control chars & '..', truncate <= 120 chars."""
    base = str(raw_name or "").replace("..", " ")
    base = UNSAFE_FILENAME_CHARS_RE.sub(" ", base)
    base = MULTI_SPACE_RE.sub(" ", base).strip(" .")

    if forced_ext:
        ext = forced_ext.lower()
        stem = Path(base).stem if base else "tai-lieu"
    else:
        ext = Path(base).suffix.lower()
        stem = Path(base).stem

    stem = stem.replace("..", " ").strip(" .")
    if not stem:
        stem = "tai-lieu"

    max_stem = max(1, max_len - len(ext))
    if len(stem) > max_stem:
        stem = stem[:max_stem].rstrip(" .")
        if not stem:
            stem = "tai-lieu"

    return f"{stem}{ext}"


def read_and_validate_library_stream(
    stream: BinaryIO,
    filename: str,
    *,
    remaining_batch_bytes: int = MAX_LIBRARY_BATCH_BYTES,
) -> tuple[bytes, str, str]:
    """Validate extension, size (<= 25 MB & batch cap), magic bytes / UTF-8 for library upload.

    Returns (bytes_data, sanitized_filename, kind).
    """
    raw_ext = Path(str(filename or "")).suffix.lower()
    if raw_ext not in ALLOWED_LIBRARY_EXTENSIONS:
        raise ApiError(
            "INVALID_INPUT",
            f"Đuôi tệp '{raw_ext or '(không có)'}' không được phép tải lên thư viện "
            "(chỉ chấp nhận: md, txt, pdf, png, jpg, jpeg, webp, gif).",
            status_code=400,
        )

    chunks: list[bytes] = []
    total = 0
    cap = min(MAX_LIBRARY_FILE_BYTES, remaining_batch_bytes)
    while True:
        chunk = stream.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_LIBRARY_FILE_BYTES:
            raise ApiError(
                "INVALID_INPUT",
                f"Tệp '{filename}' vượt quá giới hạn 25 MB mỗi tệp.",
                status_code=400,
            )
        if total > cap:
            raise ApiError(
                "INVALID_INPUT",
                "Tổng dung lượng đợt tải lên vượt quá giới hạn 200 MB.",
                status_code=400,
            )
        chunks.append(chunk)

    data = b"".join(chunks)
    if not data:
        raise ApiError("INVALID_INPUT", f"Tệp '{filename}' đang rỗng.", status_code=400)

    if raw_ext in (".md", ".txt"):
        if b"\x00" in data:
            raise ApiError(
                "INVALID_INPUT",
                f"Tệp văn bản '{filename}' chứa byte nhị phân không hợp lệ.",
                status_code=400,
            )
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ApiError(
                "INVALID_INPUT",
                f"Tệp '{filename}' phải được mã hóa UTF-8 hợp lệ.",
                status_code=400,
            ) from exc
        kind = "markdown" if raw_ext == ".md" else "other"
    else:
        detected = detect_library_binary_magic(data[:16])
        expected_map = {
            ".pdf": "pdf",
            ".png": "png",
            ".jpg": "jpg",
            ".jpeg": "jpg",
            ".webp": "webp",
            ".gif": "gif",
        }
        if detected != expected_map[raw_ext]:
            raise ApiError(
                "INVALID_INPUT",
                f"Nội dung tệp '{filename}' không khớp với định dạng {raw_ext} (kiểm tra magic bytes thất bại).",
                status_code=400,
            )
        kind = "pdf" if raw_ext == ".pdf" else "image"

    clean_name = sanitize_library_filename(filename, forced_ext=raw_ext)
    return data, clean_name, kind


def write_bytes_atomic(target: Path, data: bytes) -> None:
    """Atomically write bytes via sibling .tmp + os.replace with FUSE fallback."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target.parent / f".{target.name}.tmp.{os.getpid()}.{secrets.token_hex(4)}"
    try:
        with open(tmp_path, "wb") as fh:
            fh.write(data)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        try:
            os.replace(tmp_path, target)
            return
        except OSError:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
            with open(target, "wb") as fh:
                fh.write(data)
                fh.flush()
            if target.stat().st_size != len(data):
                raise OSError(
                    f"Kích thước tệp sau khi ghi không khớp ({target.stat().st_size} != {len(data)})."
                )
    finally:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass


def _validate_rel_path_syntax(rel_path: str) -> list[str]:
    if not rel_path or "\x00" in rel_path or "\\" in rel_path:
        raise ApiError("INVALID_INPUT", "Đường dẫn tệp không hợp lệ.", status_code=400)
    if rel_path.startswith("/"):
        raise ApiError("INVALID_INPUT", "Không chấp nhận đường dẫn tuyệt đối.", status_code=400)
    parts = [p for p in rel_path.split("/") if p != ""]
    if not parts or any(part in (".", "..") for part in parts):
        raise ApiError("INVALID_INPUT", "Đường dẫn tệp chứa thành phần không hợp lệ.", status_code=400)
    return parts


def resolve_safe_file(drive_dir: Path, rel_path: str) -> tuple[Path, str, dict[str, str]]:
    """Resolve rel_path strictly inside courses/ or submission attachment dirs.

    Blocks '..', absolute paths, _trash/, symlinks escaping allowed roots, and non-whitelisted extensions.
    Returns (resolved_path, media_type, extra_headers).
    """
    parts = _validate_rel_path_syntax(rel_path)
    if "_trash" in parts:
        raise ApiError("NOT_FOUND", "Không được phép truy cập tệp trong thùng rác.", status_code=404)

    filename = parts[-1]
    if filename.lower() in BLOCKED_FILENAMES or filename.startswith("."):
        raise ApiError("NOT_FOUND", "Không được phép truy cập tệp này.", status_code=404)

    ext = Path(filename).suffix.lower()
    media_type = ALLOWED_SERVE_EXTENSIONS.get(ext)
    if media_type is None:
        raise ApiError(
            "INVALID_INPUT",
            f"Đuôi tệp '{ext or '(không có)'}' không nằm trong danh sách cho phép.",
            status_code=400,
        )

    courses_root = (drive_dir / "courses").resolve()
    submissions_root = (drive_dir / "submissions").resolve()

    if parts[0] == "submissions":
        if len(parts) < 4:
            raise ApiError("NOT_FOUND", "Tệp không thuộc thư mục đính kèm.", status_code=404)
        parent_folder = parts[-2]
        if not (parent_folder.endswith("_attachments") or parent_folder.startswith("draft_attempt_")):
            raise ApiError("NOT_FOUND", "Chỉ được truy cập tệp trong thư mục đính kèm.", status_code=404)
        allowed_root = submissions_root
        candidate = drive_dir.joinpath(*parts)
    elif parts[0] == "courses":
        allowed_root = courses_root
        candidate = drive_dir.joinpath(*parts)
    else:
        allowed_root = courses_root
        candidate = drive_dir / "courses" / Path(*parts)

    try:
        resolved = candidate.resolve(strict=True)
    except OSError as exc:
        raise ApiError("NOT_FOUND", "Không tìm thấy tệp yêu cầu.", status_code=404) from exc

    if not resolved.is_file():
        raise ApiError("NOT_FOUND", "Không tìm thấy tệp yêu cầu.", status_code=404)

    if not resolved.is_relative_to(allowed_root):
        raise ApiError("INVALID_INPUT", "Đường dẫn vượt ra ngoài thư mục cho phép.", status_code=400)

    # Extra defense against symlink pointing into courses/_trash
    trash_root = (courses_root / "_trash").resolve()
    if resolved.is_relative_to(trash_root):
        raise ApiError("NOT_FOUND", "Không được phép truy cập tệp trong thùng rác.", status_code=404)

    extra_headers: dict[str, str] = {"X-Content-Type-Options": "nosniff"}
    if ext == ".svg":
        extra_headers["Content-Security-Policy"] = "sandbox"

    return resolved, media_type, extra_headers
