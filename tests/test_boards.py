"""Tests for Writeboard (.pnote v2) API, optimistic locking, PNG replacement, and submit integration."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.importer import import_courses
from tests.conftest import copy_sample_course, make_png_bytes


def _sample_pnote_doc(num_pages: int = 1, items_on_p0: int = 1) -> dict:
    pages = []
    for i in range(num_pages):
        items = []
        if i == 0:
            for j in range(items_on_p0):
                items.append(
                    {
                        "k": "stroke",
                        "p": [[10.0 + j, 20.0, 0.5], [40.0 + j, 55.0, 0.6]],
                        "c": "#25283a",
                        "w": 3.0,
                        "a": 1.0,
                    }
                )
        pages.append({"version": 1, "background": {"color": "#ffffff", "pattern": "grid"}, "items": items})
    return {
        "version": 2,
        "current": 0,
        "meta": {
            "lesson_key": "CHEM201::L01",
            "question_id": "Q02",
            "page": {"format": "A5", "orientation": "portrait", "w": 559, "h": 794},
        },
        "pages": pages,
    }


def test_board_crud_optimistic_lock_and_validation(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    att = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "practice"}).json()
    att_id = att["id"]

    # MCQ rejected with 400
    assert client.get(f"/api/attempts/{att_id}/answers/Q01/board").status_code == 400
    assert (
        client.put(
            f"/api/attempts/{att_id}/answers/Q01/board",
            json={"base_rev": 0, "doc": _sample_pnote_doc()},
        ).status_code
        == 400
    )

    # GET when not created yet
    r0 = client.get(f"/api/attempts/{att_id}/answers/Q02/board")
    assert r0.status_code == 200
    assert r0.json()["exists"] is False
    assert r0.json()["doc"] is None

    # PUT rev 0 -> 1
    doc1 = _sample_pnote_doc(num_pages=1, items_on_p0=2)
    doc1["current"] = 99  # should be clamped to 0
    r1 = client.put(f"/api/attempts/{att_id}/answers/Q02/board", json={"base_rev": 0, "doc": doc1})
    assert r1.status_code == 200
    assert r1.json()["rev"] == 1
    assert r1.json()["pages"] == 1
    assert r1.json()["items_count"] == 2

    # Attempt detail shows board meta & counts Q02 as answered
    att_detail = client.get(f"/api/attempts/{att_id}").json()
    q02_ans = [a for a in att_detail["answers"] if a["qid"] == "Q02"][0]
    assert q02_ans["grade_status"] == "answered"
    assert q02_ans["board"]["rev"] == 1
    assert q02_ans["board"]["items_count"] == 2

    # Conflict when base_rev is stale (0 != 1) -> 409 with server payload, does NOT overwrite
    r_conf = client.put(
        f"/api/attempts/{att_id}/answers/Q02/board",
        json={"base_rev": 0, "doc": _sample_pnote_doc(num_pages=2, items_on_p0=1)},
    )
    assert r_conf.status_code == 409
    conf_body = r_conf.json()
    assert conf_body["error"]["code"] == "CONFLICT"
    assert conf_body["server"]["rev"] == 1
    assert conf_body["server"]["doc"]["current"] == 0

    # Valid PUT base_rev=1 -> rev=2
    r2 = client.put(
        f"/api/attempts/{att_id}/answers/Q02/board",
        json={"base_rev": 1, "doc": _sample_pnote_doc(num_pages=2, items_on_p0=3)},
    )
    assert r2.status_code == 200
    assert r2.json()["rev"] == 2
    assert r2.json()["pages"] == 2

    # Validation rejections: unknown k, > 20 pages, > 5 MB
    bad_k = _sample_pnote_doc()
    bad_k["pages"][0]["items"][0]["k"] = "unknown_shape"
    assert client.put(f"/api/attempts/{att_id}/answers/Q02/board", json={"base_rev": 2, "doc": bad_k}).status_code == 400

    too_many_pages = _sample_pnote_doc(num_pages=21)
    assert (
        client.put(f"/api/attempts/{att_id}/answers/Q02/board", json={"base_rev": 2, "doc": too_many_pages}).status_code
        == 400
    )

    huge_doc = _sample_pnote_doc()
    huge_doc["pages"][0]["items"].append(
        {"k": "text", "p": [[10, 10, 0.5]], "t": "x" * (5 * 1024 * 1024 + 50)}
    )
    assert client.put(f"/api/attempts/{att_id}/answers/Q02/board", json={"base_rev": 2, "doc": huge_doc}).status_code == 400


def test_board_images_atomic_replace_submit_pnote_and_stale_warning(
    env_paths: dict[str, Path], client: TestClient
) -> None:
    copy_sample_course(env_paths["drive_dir"])
    import_courses()

    att = client.post("/api/attempts", json={"lesson_key": "CHEM201::L01", "mode": "practice"}).json()
    att_id = att["id"]

    # Save 2-page board (rev=1)
    client.put(
        f"/api/attempts/{att_id}/answers/Q02/board",
        json={"base_rev": 0, "doc": _sample_pnote_doc(num_pages=2, items_on_p0=1)},
    )

    # Reject rev > current rev
    r_bad_rev = client.post(
        f"/api/attempts/{att_id}/answers/Q02/board/images",
        data={"rev": "5", "page_count": "1"},
        files={"page_1": ("p1.png", make_png_bytes(), "image/png")},
    )
    assert r_bad_rev.status_code == 400

    # Upload 2 pages for rev=1
    r_img2 = client.post(
        f"/api/attempts/{att_id}/answers/Q02/board/images",
        data={"rev": "1", "page_count": "2"},
        files={
            "page_1": ("p1.png", make_png_bytes(), "image/png"),
            "page_2": ("p2.png", make_png_bytes(), "image/png"),
        },
    )
    assert r_img2.status_code == 200, r_img2.text
    assert r_img2.json()["images_rev"] == 1
    assert r_img2.json()["count"] == 2
    p2_old_rel = r_img2.json()["attachments"][1]["rel_path"]
    assert (env_paths["drive_dir"] / p2_old_rel).is_file()

    # Replace with 1 page -> old page 2 file must be deleted!
    r_img1 = client.post(
        f"/api/attempts/{att_id}/answers/Q02/board/images",
        data={"rev": "1", "page_count": "1"},
        files={"page_1": ("p1.png", make_png_bytes(), "image/png")},
    )
    assert r_img1.status_code == 200
    assert r_img1.json()["count"] == 1
    assert not (env_paths["drive_dir"] / p2_old_rel).exists()

    # Edit board to rev=2 WITHOUT re-uploading images -> images_rev (1) < rev (2) => stale warning on submit!
    client.put(
        f"/api/attempts/{att_id}/answers/Q02/board",
        json={"base_rev": 1, "doc": _sample_pnote_doc(num_pages=1, items_on_p0=2)},
    )

    sub = client.post(f"/api/attempts/{att_id}/submit")
    assert sub.status_code == 200
    sub_data = sub.json()
    assert "board_images_stale:Q02" in sub_data["warnings"]

    exp_path = Path(sub_data["export"]["path"])
    att_dir = env_paths["drive_dir"] / exp_path.parent / f"{exp_path.stem}_attachments"
    assert (att_dir / "Q02_board_p1.png").is_file()
    assert (att_dir / "Q02_board.pnote").is_file()
    pnote_saved = json.loads((att_dir / "Q02_board.pnote").read_text(encoding="utf-8"))
    assert pnote_saved["version"] == 2 and len(pnote_saved["pages"][0]["items"]) == 2

    md_text = (env_paths["drive_dir"] / exp_path).read_text(encoding="utf-8")
    assert "(bảng viết, trang 1)" in md_text
    assert "board_images_stale" in md_text

    # After submit: GET board still works, PUT returns 409
    assert client.get(f"/api/attempts/{att_id}/answers/Q02/board").status_code == 200
    assert (
        client.put(
            f"/api/attempts/{att_id}/answers/Q02/board",
            json={"base_rev": 2, "doc": _sample_pnote_doc()},
        ).status_code
        == 409
    )
