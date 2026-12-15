"""Safe attachment validation (magic bytes, size/count limits) and file serving."""

from __future__ import annotations

from pathlib import Path
from typing import BinaryIO

from backend.errors import ApiError

MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024  # 8 MB
MAX_ATTACHMENTS_PER_ANSWER = 6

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


def detect_image_magic(header: bytes) -> tuple[str, str] | None:
    """Inspect magic bytes and return (mime, extension) for PNG, JPEG, or WebP."""
    if len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n":
        return ("image/png", ".png")
    if len(header) >= 3 and header[:3] == b"\xff\xd8\xff":
        return ("image/jpeg", ".jpg")
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return ("image/webp", ".webp")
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

    Blocks '..', absolute paths, symlinks escaping allowed roots, and non-whitelisted extensions.
    Returns (resolved_path, media_type, extra_headers).
    """
    parts = _validate_rel_path_syntax(rel_path)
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
        # Only allow files inside attachment directories under submissions/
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

    extra_headers: dict[str, str] = {"X-Content-Type-Options": "nosniff"}
    if ext == ".svg":
        extra_headers["Content-Security-Policy"] = "sandbox"

    return resolved, media_type, extra_headers
