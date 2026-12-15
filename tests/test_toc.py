"""Tests for custom JSON Table of Contents (validation, folder matching, migration 003, API & Auto-Sync)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from backend.config import MIGRATIONS_DIR
from backend.db import get_connection, init_db
from backend.importer import import_courses
from backend.toc import is_toc_filename, validate_toc_data, validate_toc_file_data
from backend.watcher import scan_tree_fingerprint
from tests.conftest import copy_sample_course, write_json


def _make_pdf_bytes() -> bytes:
    return b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"


def test_toc_filename_detection_and_validation() -> None:
    assert is_toc_filename("GiaoTrinh.pdf.toc.json") is True
    assert is_toc_filename("lecture.toc.json") is True
    assert is_toc_filename("toc.json") is True
    assert is_toc_filename("_toc.json") is True
    assert is_toc_filename("lesson.json") is False
    assert is_toc_filename("subject.json") is False
    assert is_toc_filename("random.json") is False
    assert is_toc_filename(".hidden.toc.json") is False

    # Valid nested tree + page_offset
    valid = validate_toc_data(
        {
            "schema_version": "1.0",
            "title": "Hóa Phân Tích",
            "page_offset": 12,
            "items": [
                {
                    "title": "Chương 1. Axit - Bazơ",
                    "page": 1,
                    "children": [
                        {"title": "1.1 Định luật tác dụng khối lượng", "page": 3, "note": "Cơ bản"},
                    ],
                },
                {"title": "Chương 2. Dung dịch đệm", "page": 20},
            ],
        }
    )
    assert valid["valid"] is True, valid["errors"]
    assert valid["normalized"]["page_offset"] == 12
    assert valid["normalized"]["items"][0]["children"][0]["level"] == 2
    assert valid["normalized"]["items"][0]["children"][0]["note"] == "Cơ bản"

    # Invalid cases
    assert validate_toc_data({"schema_version": "2.0", "items": [{"title": "A", "page": 1}]})["valid"] is False
    assert validate_toc_data({"items": []})["valid"] is False
    assert validate_toc_data({"items": [{"title": "A", "page": 0}]})["valid"] is False
    assert validate_toc_data({"items": [{"title": "A", "page": True}]})["valid"] is False
    assert validate_toc_data({"page_offset": 999, "items": [{"title": "A", "page": 1}]})["valid"] is False
    assert validate_toc_data({"target": "../secret.pdf", "items": [{"title": "A", "page": 1}]})["valid"] is False

    # Depth > 5 rejected
    deep = {"title": "L6", "page": 6}
    for lvl in range(5, 0, -1):
        deep = {"title": f"L{lvl}", "page": lvl, "children": [deep]}
    assert validate_toc_data({"items": [deep]})["valid"] is False

    # Multi-document manifest (dict and list forms)
    m_dict = validate_toc_file_data(
        {
            "schema_version": "1.0",
            "documents": {
                "book.pdf": {"page_offset": 2, "items": [{"title": "Ch 1", "page": 1}]},
                "lecture.md": {"items": [{"title": "Muc 1", "heading": "1. Muc 1"}]},
            },
        }
    )
    assert m_dict["valid"] is True
    assert m_dict["kind"] == "manifest"
    assert len(m_dict["entries"]) == 2


def test_migration_003_adds_toc_columns_cleanly(tmp_path: Path) -> None:
    db_path = tmp_path / "v002.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript((MIGRATIONS_DIR / "001_init.sql").read_text(encoding="utf-8"))
    conn.executescript((MIGRATIONS_DIR / "002_library_boards.sql").read_text(encoding="utf-8"))
    conn.execute("INSERT INTO schema_migrations VALUES ('001_init', '2026-12-15T00:00:00Z')")
    conn.execute("INSERT INTO schema_migrations VALUES ('002_library_boards', '2026-12-15T00:00:00Z')")
    conn.commit()
    conn.close()

    applied = init_db(db_path)
    assert applied == ["003_document_tocs"]
    assert init_db(db_path) == []

    with get_connection(db_path) as c:
        res_cols = {r["name"] for r in c.execute("PRAGMA table_info(resources)").fetchall()}
        les_cols = {r["name"] for r in c.execute("PRAGMA table_info(lessons)").fetchall()}
        assert {"toc_json", "toc_rel_path"}.issubset(res_cols)
        assert {"lecture_toc_json", "lecture_toc_rel_path"}.issubset(les_cols)
        assert c.execute("PRAGMA foreign_key_check").fetchall() == []


def test_importer_matches_sidecars_manifests_and_hides_toc_files(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    subj_dir = copy_sample_course(env_paths["drive_dir"])
    lesson_dir = subj_dir / "L01_CanBangAxitBazo"
    subj_lib = subj_dir / "_library"
    subj_lib.mkdir(parents=True, exist_ok=True)

    # 1. Subject PDF + full-name sidecar (<file>.toc.json)
    pdf_path = subj_lib / "GiaoTrinh_Hoa.pdf"
    pdf_path.write_bytes(_make_pdf_bytes())
    write_json(
        subj_lib / "GiaoTrinh_Hoa.pdf.toc.json",
        {
            "schema_version": "1.0",
            "page_offset": 5,
            "items": [
                {"title": "Chương 1. Cân bằng", "page": 1},
                {"title": "Chương 2. Chuẩn độ", "page": 22},
            ],
        },
    )

    # 2. Lesson lecture.md + stem sidecar (lecture.toc.json)
    write_json(
        lesson_dir / "lecture.toc.json",
        {
            "schema_version": "1.0",
            "title": "Mục lục Bài L01",
            "items": [
                {"title": "1. Định luật tác dụng khối lượng", "heading": "1. Định luật tác dụng khối lượng"},
                {"title": "2. Điều kiện proton", "match": "Với muối lưỡng tính"},
            ],
        },
    )

    # 3. Lesson materials/ multi-doc manifest (toc.json)
    write_json(
        lesson_dir / "materials" / "toc.json",
        {
            "schema_version": "1.0",
            "documents": {
                "bang_hang_so.md": {
                    "items": [{"title": "Bảng pKa", "heading": "Bảng hằng số axit"}]
                }
            },
        },
    )

    # 4. Broken .toc.json should NOT fail course import (only records warning)
    (subj_lib / "broken.toc.json").write_text("{not valid json", encoding="utf-8")

    # Watcher fingerprint includes *.toc.json so Auto-Sync detects changes!
    fp = scan_tree_fingerprint(env_paths["drive_dir"] / "courses", mode="courses")
    fp_paths = {entry[0] for entry in fp}
    assert "CHEM201_HoaPhanTich/_library/GiaoTrinh_Hoa.pdf.toc.json" in fp_paths
    assert "CHEM201_HoaPhanTich/L01_CanBangAxitBazo/lecture.toc.json" in fp_paths

    res = import_courses()
    assert res["subjects"] == 1
    assert res["lessons"] == 1
    assert res["errors"] == []
    assert any("broken.toc.json" in w["target"] for w in res["warnings"])

    # .toc.json files must NOT appear as ordinary resources in /api/library
    lib = client.get("/api/library").json()
    rel_paths = [r["rel_path"] for r in lib["resources"]]
    assert not any(p.endswith(".toc.json") or p.endswith("/toc.json") for p in rel_paths)

    pdf_res = next(r for r in lib["resources"] if r["rel_path"].endswith("GiaoTrinh_Hoa.pdf"))
    assert pdf_res["has_toc"] is True
    assert pdf_res["toc_items_count"] == 2

    mat_res = next(r for r in lib["resources"] if r["rel_path"].endswith("bang_hang_so.md"))
    assert mat_res["has_toc"] is True
    assert mat_res["toc_items_count"] == 1

    # Lesson detail includes lecture_toc and passes anti-leak
    lesson_resp = client.get("/api/lessons/CHEM201/L01")
    assert lesson_resp.status_code == 200
    lesson_data = lesson_resp.json()
    assert lesson_data["lecture_toc"] is not None
    assert len(lesson_data["lecture_toc"]["items"]) == 2
    assert lesson_data["lecture_toc_rel_path"].endswith("lecture.toc.json")

    # Removing sidecar clears TOC on next import and marks changed=True
    (subj_lib / "GiaoTrinh_Hoa.pdf.toc.json").unlink()
    (subj_lib / "broken.toc.json").unlink()
    res2 = import_courses()
    assert res2["changed"] is True
    lib2 = client.get("/api/library").json()
    pdf_res2 = next(r for r in lib2["resources"] if r["rel_path"].endswith("GiaoTrinh_Hoa.pdf"))
    assert pdf_res2["has_toc"] is False
    assert pdf_res2["toc_items_count"] == 0


def test_toc_rest_endpoints_and_library_upload_sidecar(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    # Upload a PDF + its .toc.json sidecar together via /api/library/upload
    toc_payload = json.dumps(
        {
            "schema_version": "1.0",
            "page_offset": 1,
            "items": [{"title": "Chương 1", "page": 2}],
        },
        ensure_ascii=False,
    ).encode("utf-8")

    r_up = client.post(
        "/api/library/upload",
        data={"scope": "subject", "subject_id": "CHEM201"},
        files=[
            ("file", ("Sach_Mau.pdf", _make_pdf_bytes(), "application/pdf")),
            ("file", ("Sach_Mau.pdf.toc.json", toc_payload, "application/json")),
        ],
    )
    assert r_up.status_code == 200, r_up.text
    up_data = r_up.json()
    assert up_data["count"] == 1
    assert up_data["tocs_saved"] == 1
    assert up_data["tocs_linked"] >= 1
    res_id = up_data["items"][0]["id"]
    assert up_data["items"][0]["has_toc"] is True

    # Non-TOC .json upload is still rejected cleanly
    r_bad_json = client.post(
        "/api/library/upload",
        data={"scope": "global"},
        files=[("file", ("random.json", b'{"hello": 1}', "application/json"))],
    )
    assert r_bad_json.status_code == 400

    # GET / PUT / DELETE /api/library/{id}/toc
    g1 = client.get(f"/api/library/{res_id}/toc")
    assert g1.status_code == 200
    assert g1.json()["has_toc"] is True
    assert g1.json()["toc"]["page_offset"] == 1

    p1 = client.put(
        f"/api/library/{res_id}/toc",
        json={
            "raw_json": json.dumps(
                {
                    "schema_version": "1.0",
                    "page_offset": 3,
                    "items": [
                        {"title": "Phần A", "page": 1},
                        {"title": "Phần B", "page": 10},
                    ],
                },
                ensure_ascii=False,
            )
        },
    )
    assert p1.status_code == 200, p1.text
    assert p1.json()["toc_items_count"] == 2
    assert p1.json()["toc"]["page_offset"] == 3

    # Verify sidecar was persisted on disk
    sidecar_rel = p1.json()["toc_rel_path"]
    assert (env_paths["drive_dir"] / "courses" / sidecar_rel).is_file()

    # DELETE removes sidecar & clears DB
    d1 = client.delete(f"/api/library/{res_id}/toc")
    assert d1.status_code == 200
    assert d1.json()["removed_file"] is True
    assert not (env_paths["drive_dir"] / "courses" / sidecar_rel).exists()
    assert client.get(f"/api/library/{res_id}/toc").json()["has_toc"] is False

    # GET / PUT / DELETE /api/lessons/{subject_id}/{code}/lecture/toc
    assert client.get("/api/lessons/CHEM201/L01/lecture/toc").json()["has_toc"] is False

    lp = client.put(
        "/api/lessons/CHEM201/L01/lecture/toc",
        json={
            "toc": {
                "schema_version": "1.0",
                "items": [{"title": "Định luật tác dụng khối lượng", "heading": "1. Định luật tác dụng khối lượng"}],
            }
        },
    )
    assert lp.status_code == 200, lp.text
    assert lp.json()["has_toc"] is True
    lec_sidecar = env_paths["drive_dir"] / "courses" / lp.json()["toc_rel_path"]
    assert lec_sidecar.is_file()

    ld = client.delete("/api/lessons/CHEM201/L01/lecture/toc")
    assert ld.status_code == 200
    assert ld.json()["removed_file"] is True
    assert not lec_sidecar.exists()
    assert client.get("/api/lessons/CHEM201/L01/lecture/toc").json()["has_toc"] is False
