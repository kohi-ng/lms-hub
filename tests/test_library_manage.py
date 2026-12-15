"""Tests for manageable 3-tier Library API, soft-delete/trash, importer preservation, and watcher coordination."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from backend.files import MAX_LIBRARY_FILE_BYTES
from backend.importer import import_courses
from backend.watcher import scan_tree_fingerprint
from tests.conftest import copy_sample_course, make_jpeg_bytes, make_png_bytes, make_webp_bytes


def _make_pdf_bytes() -> bytes:
    return b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


def _make_gif_bytes() -> bytes:
    return b"GIF89a\x01\x00\x01\x00\x00\x00\x00;"


def test_library_upload_valid_and_invalid_extensions_magic_and_size(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    # Valid uploads across all 3 tiers & allowed types
    r_glob = client.post(
        "/api/library/upload",
        data={"scope": "global", "title": "Sổ tay chung"},
        files=[("file", ("handbook.pdf", _make_pdf_bytes(), "application/pdf"))],
    )
    assert r_glob.status_code == 200, r_glob.text
    g_item = r_glob.json()["items"][0]
    assert g_item["scope"] == "global"
    assert g_item["origin"] == "upload"
    assert g_item["title"] == "Sổ tay chung"
    assert g_item["rel_path"].startswith("_library/")
    assert (env_paths["drive_dir"] / "courses" / g_item["rel_path"]).is_file()

    r_subj = client.post(
        "/api/library/upload",
        data={"scope": "subject", "subject_id": "CHEM201"},
        files=[
            ("file", ("so_do.png", make_png_bytes(), "image/png")),
            ("file", ("photo.jpg", make_jpeg_bytes(), "image/jpeg")),
            ("file", ("anim.gif", _make_gif_bytes(), "image/gif")),
            ("file", ("pic.webp", make_webp_bytes(), "image/webp")),
            ("file", ("ghi_chu.txt", "Nội dung UTF-8 tiếng Việt".encode("utf-8"), "text/plain")),
        ],
    )
    assert r_subj.status_code == 200, r_subj.text
    assert r_subj.json()["count"] == 5
    for it in r_subj.json()["items"]:
        assert it["rel_path"].startswith("CHEM201_HoaPhanTich/_library/")

    r_lesson = client.post(
        "/api/library/upload",
        data={"scope": "lesson", "subject_id": "CHEM201", "lesson_code": "L01"},
        files=[("file", ("Bài tập ../ đặc biệt: ?*.md", "# Đề bài".encode("utf-8"), "text/markdown"))],
    )
    assert r_lesson.status_code == 200, r_lesson.text
    l_item = r_lesson.json()["items"][0]
    assert l_item["rel_path"].startswith("CHEM201_HoaPhanTich/L01_CanBangAxitBazo/materials/")
    assert ".." not in l_item["rel_path"]
    assert "Bài tập" in l_item["raw_title"]

    # Duplicate filename -> suffix -2
    r_dup = client.post(
        "/api/library/upload",
        data={"scope": "global"},
        files=[("file", ("handbook.pdf", _make_pdf_bytes(), "application/pdf"))],
    )
    assert r_dup.status_code == 200
    assert r_dup.json()["items"][0]["raw_title"] == "handbook-2.pdf"

    # Disallowed extensions: svg, html, sh
    for bad_name, blob in [
        ("evil.svg", b"<svg></svg>"),
        ("page.html", b"<html></html>"),
        ("run.sh", b"#!/bin/sh\n"),
    ]:
        r_bad = client.post(
            "/api/library/upload",
            data={"scope": "global"},
            files=[("file", (bad_name, blob, "application/octet-stream"))],
        )
        assert r_bad.status_code == 400, f"{bad_name} should be rejected"

    # Spoofed .pdf with non-PDF content -> rejected
    r_fake_pdf = client.post(
        "/api/library/upload",
        data={"scope": "global"},
        files=[("file", ("spoof.pdf", b"not a real pdf document", "application/pdf"))],
    )
    assert r_fake_pdf.status_code == 400

    # Non-UTF8 .md -> rejected
    r_bad_utf8 = client.post(
        "/api/library/upload",
        data={"scope": "global"},
        files=[("file", ("broken.md", b"\xff\xfe\xfd", "text/markdown"))],
    )
    assert r_bad_utf8.status_code == 400

    # Oversized > 25 MB -> rejected
    r_huge = client.post(
        "/api/library/upload",
        data={"scope": "global"},
        files=[("file", ("huge.pdf", _make_pdf_bytes() + b"0" * (MAX_LIBRARY_FILE_BYTES + 16), "application/pdf"))],
    )
    assert r_huge.status_code == 400


def test_library_notes_patch_default_soft_delete_restore_and_importer_safety(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    # Create Markdown note at lesson tier
    r_note = client.post(
        "/api/library/notes",
        json={
            "scope": "lesson",
            "subject_id": "CHEM201",
            "lesson_code": "L01",
            "title": "Ghi chú cân bằng proton",
            "content_md": "# Ghi chú\n\nCông thức $[H^+]$ quan trọng.",
        },
    )
    assert r_note.status_code == 200, r_note.text
    note = r_note.json()
    assert note["origin"] == "note"
    assert note["title"] == "Ghi chú cân bằng proton"
    note_id = note["id"]
    orig_rel = note["rel_path"]

    # PATCH display_title (DB only, disk filename unchanged) + set is_default=True (clears lecture.md default)
    r_patch = client.patch(
        f"/api/library/{note_id}",
        json={"display_title": "Tóm tắt ĐKP (đã sửa tên)", "is_default": True},
    )
    assert r_patch.status_code == 200
    patched = r_patch.json()
    assert patched["title"] == "Tóm tắt ĐKP (đã sửa tên)"
    assert patched["rel_path"] == orig_rel
    assert patched["is_default"] is True

    # Ensure only 1 default exists in lesson L01
    l_list = client.get("/api/library?lesson_key=CHEM201::L01").json()["resources"]
    defaults = [it for it in l_list if it["is_default"]]
    assert len(defaults) == 1 and defaults[0]["id"] == note_id

    # Setting is_default on global item -> 400
    r_g = client.post(
        "/api/library/notes",
        json={"scope": "global", "title": "Quy ước chung", "content_md": "Hello"},
    ).json()
    r_bad_def = client.patch(f"/api/library/{r_g['id']}", json={"is_default": True})
    assert r_bad_def.status_code == 400

    # Re-running importer MUST preserve display_title and origin='note'
    res_imp = import_courses()
    assert res_imp["errors"] == []
    after_imp = [it for it in client.get("/api/library?lesson_key=CHEM201::L01").json()["resources"] if it["id"] == note_id][0]
    assert after_imp["title"] == "Tóm tắt ĐKP (đã sửa tên)"
    assert after_imp["origin"] == "note"

    # Soft delete -> moves to courses/_trash/, hidden from normal listing, blocked by /api/files, ignored by watcher & importer
    r_del = client.delete(f"/api/library/{note_id}")
    assert r_del.status_code == 200
    del_data = r_del.json()
    trash_rel = del_data["trash_rel_path"]
    assert trash_rel.startswith("_trash/")
    assert (env_paths["drive_dir"] / "courses" / trash_rel).is_file()
    assert not (env_paths["drive_dir"] / "courses" / orig_rel).exists()

    # /api/files rejects trashed path
    assert client.get(f"/api/files/{trash_rel}").status_code == 404

    # Watcher fingerprint ignores _trash/
    fp = scan_tree_fingerprint(env_paths["drive_dir"] / "courses", mode="courses")
    assert all("_trash" not in rel for rel, _, _ in fp)

    # Importer ignores _trash/ and leaves trashed row intact
    import_courses()
    with_trash = client.get("/api/library?include_trashed=1").json()["resources"]
    trashed_items = [it for it in with_trash if it["id"] == note_id]
    assert len(trashed_items) == 1 and trashed_items[0]["trashed_at"] is not None

    # Create a conflicting file at the original path, then restore -> renamed=True with suffix -2
    (env_paths["drive_dir"] / "courses" / orig_rel).write_text("# Conflict file", encoding="utf-8")
    r_restore = client.post(f"/api/library/{note_id}/restore")
    assert r_restore.status_code == 200
    rest = r_restore.json()
    assert rest["restored"] is True
    assert rest["renamed"] is True
    assert rest["resource"]["trashed_at"] is None
    assert "-2.md" in rest["resource"]["rel_path"]
    assert (env_paths["drive_dir"] / "courses" / rest["resource"]["rel_path"]).is_file()


def test_library_query_with_parents_counts_and_accent_insensitive_search(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    client.post(
        "/api/library/notes",
        json={"scope": "global", "title": "Công thức Đại cương", "content_md": "Global"},
    )
    client.post(
        "/api/library/notes",
        json={"scope": "subject", "subject_id": "CHEM201", "title": "Bảng tuần hoàn", "content_md": "Subj"},
    )

    resp = client.get("/api/library?lesson_key=CHEM201::L01&with_parents=1")
    assert resp.status_code == 200
    data = resp.json()
    scopes = {r["scope"] for r in data["resources"]}
    assert scopes == {"global", "subject", "lesson"}
    assert data["counts"]["global"] == 1
    assert data["counts"]["subject"] == 1
    assert data["counts"]["lesson"] >= 2

    # Accent-insensitive search (no Vietnamese diacritics)
    q_resp = client.get("/api/library?q=cong thuc dai cuong").json()
    assert len(q_resp["resources"]) == 1
    assert q_resp["resources"][0]["title"] == "Công thức Đại cương"
