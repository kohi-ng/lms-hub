"""Groups 7 & 8: Attachment magic-byte/size/count/delete tests & safe file serving security tests."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from backend.files import MAX_ATTACHMENT_BYTES
from backend.importer import import_courses
from tests.conftest import copy_sample_course, make_jpeg_bytes, make_png_bytes, make_webp_bytes


def test_attachment_validation_limits_delete_and_relocation(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    att = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "practice"}).json()
    att_id = att["id"]

    # Fake .jpg containing plain text -> rejected
    r_fake = client.post(
        f"/api/attempts/{att_id}/answers/Q02/attachments",
        files={"file": ("spoof.jpg", b"<html>not an image</html>", "image/jpeg")},
    )
    assert r_fake.status_code == 400
    assert r_fake.json()["error"]["code"] == "INVALID_INPUT"

    # Oversized (> 8 MB) -> rejected
    huge_png = make_png_bytes() + (b"\x00" * (MAX_ATTACHMENT_BYTES + 10))
    r_huge = client.post(
        f"/api/attempts/{att_id}/answers/Q02/attachments",
        files={"file": ("huge.png", huge_png, "image/png")},
    )
    assert r_huge.status_code == 400

    # Upload 6 valid images (PNG, JPEG, WebP) -> all succeed; 7th rejected
    valid_samples = [
        ("a.png", make_png_bytes(), "image/png"),
        ("b.jpg", make_jpeg_bytes(), "image/jpeg"),
        ("c.webp", make_webp_bytes(), "image/webp"),
        ("d.png", make_png_bytes(), "image/png"),
        ("e.jpg", make_jpeg_bytes(), "image/jpeg"),
        ("f.webp", make_webp_bytes(), "image/webp"),
    ]
    uploaded_ids: list[int] = []
    for fname, blob, mime in valid_samples:
        r_ok = client.post(
            f"/api/attempts/{att_id}/answers/Q02/attachments",
            files={"file": (fname, blob, mime)},
        )
        assert r_ok.status_code == 200, r_ok.text
        uploaded_ids.append(r_ok.json()["id"])

    r_7th = client.post(
        f"/api/attempts/{att_id}/answers/Q02/attachments",
        files={"file": ("g.png", make_png_bytes(), "image/png")},
    )
    assert r_7th.status_code == 400

    # Delete 1 attachment while in_progress
    r_del = client.delete(f"/api/attachments/{uploaded_ids[-1]}")
    assert r_del.status_code == 200
    assert r_del.json()["deleted"] is True

    # Submit relocates remaining 5 images to <stem>_attachments/
    sub = client.post(f"/api/attempts/{att_id}/submit").json()
    exp_path = Path(sub["export"]["path"])
    att_dir = env_paths["drive_dir"] / exp_path.parent / f"{exp_path.stem}_attachments"
    assert att_dir.is_dir()
    files_in_dir = sorted(p.name for p in att_dir.iterdir() if p.is_file())
    assert len(files_in_dir) == 5

    # Serve relocated attachment via /api/files/
    first_rel = f"{exp_path.parent.as_posix()}/{exp_path.stem}_attachments/{files_in_dir[0]}"
    r_serve = client.get(f"/api/files/{first_rel}")
    assert r_serve.status_code == 200

    # Deleting attachment after submit returns 409 CONFLICT
    r_del_after = client.delete(f"/api/attachments/{uploaded_ids[0]}")
    assert r_del_after.status_code == 409


def test_file_serving_security_blocks_traversal_symlinks_and_disallowed_ext(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    courses_dir = env_paths["drive_dir"] / "courses"
    outside_secret = env_paths["root"] / "secret.txt"
    outside_secret.write_text("TOP SECRET", encoding="utf-8")

    # Symlink escaping courses/
    evil_link = courses_dir / "CHEM201_HoaPhanTich" / "escape.txt"
    evil_link.symlink_to(outside_secret)

    # Disallowed extension (.py)
    py_file = courses_dir / "CHEM201_HoaPhanTich" / "script.py"
    py_file.write_text("print(1)", encoding="utf-8")

    # Allowed SVG file (must return CSP: sandbox)
    svg_file = courses_dir / "CHEM201_HoaPhanTich" / "diagram.svg"
    svg_file.write_text('<svg xmlns="http://www.w3.org/2000/svg"></svg>', encoding="utf-8")

    # 1. Valid markdown file
    r_md = client.get("/api/files/CHEM201_HoaPhanTich/L01_CanBangAxitBazo/lecture.md")
    assert r_md.status_code == 200
    assert "Cân bằng axit" in r_md.text

    # 2. Path traversal '..'
    assert client.get("/api/files/CHEM201_HoaPhanTich/../../secret.txt").status_code in (400, 404)
    assert client.get("/api/files/%2e%2e/secret.txt").status_code in (400, 404)

    # 3. Absolute path
    assert client.get(f"/api/files/{outside_secret}").status_code in (400, 404)

    # 4. Symlink outside courses/
    r_sym = client.get("/api/files/CHEM201_HoaPhanTich/escape.txt")
    assert r_sym.status_code == 400

    # 5. Disallowed extension (.py and lesson.json)
    assert client.get("/api/files/CHEM201_HoaPhanTich/script.py").status_code == 400
    assert client.get("/api/files/CHEM201_HoaPhanTich/L01_CanBangAxitBazo/lesson.json").status_code == 404

    # 6. SVG includes CSP sandbox header
    r_svg = client.get("/api/files/CHEM201_HoaPhanTich/diagram.svg")
    assert r_svg.status_code == 200
    assert r_svg.headers.get("content-security-policy") == "sandbox"
