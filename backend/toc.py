"""Custom JSON Table of Contents (TOC) validation, directory matching, and sidecar persistence.

Supported filenames inside courses/ scopes:
- Sidecar 1-1: `<filename>.toc.json` (e.g. `GiaoTrinh.pdf.toc.json`, `lecture.md.toc.json`)
  or `<stem>.toc.json` (e.g. `GiaoTrinh.toc.json`, `lecture.toc.json`).
- Multi-document folder manifest: `toc.json` or `_toc.json` with a `documents` object/array.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path
from typing import Any

from backend.errors import ApiError
from backend.files import write_bytes_atomic

TOC_SCHEMA_VERSION = "1.0"
MAX_TOC_BYTES = 1 * 1024 * 1024  # 1 MB
MAX_TOC_DEPTH = 5
MAX_TOC_ITEMS = 500
PAGE_OFFSET_MIN = -500
PAGE_OFFSET_MAX = 500
MAX_PAGE_NO = 50000
MAX_LINE_NO = 1_000_000

MANIFEST_FILENAMES = {"toc.json", "_toc.json"}
KIND_PREFERENCE_ORDER = {".pdf": 0, ".md": 1, ".markdown": 1, ".txt": 2}
SLUG_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def is_toc_filename(name: str) -> bool:
    """Return True when filename is a TOC sidecar (*.toc.json) or folder manifest (toc.json/_toc.json)."""
    lower = str(name or "").strip().lower()
    if not lower or lower.startswith("."):
        return False
    return lower.endswith(".toc.json") or lower in MANIFEST_FILENAMES


def is_shared_manifest_filename(name: str) -> bool:
    return str(name or "").strip().lower() in MANIFEST_FILENAMES


def _slugify(text: str) -> str:
    s = str(text or "").replace("đ", "d").replace("Đ", "d")
    nfd = unicodedata.normalize("NFD", s)
    ascii_s = "".join(ch for ch in nfd if not unicodedata.combining(ch)).lower()
    slug = SLUG_NON_ALNUM_RE.sub("-", ascii_s).strip("-")
    return slug or "muc"


def _is_strict_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _validate_target_str(target: Any, label: str, errors: list[str]) -> str | None:
    if target is None:
        return None
    if not isinstance(target, str) or not target.strip():
        errors.append(f"{label}: target phải là chuỗi không rỗng.")
        return None
    clean = target.strip()
    if len(clean) > 260:
        errors.append(f"{label}: target không được vượt quá 260 ký tự.")
        return None
    if "\x00" in clean or "\\" in clean or clean.startswith("/"):
        errors.append(f"{label}: target chứa ký tự hoặc đường dẫn tuyệt đối không hợp lệ.")
        return None
    parts = [p for p in clean.split("/") if p != ""]
    if not parts or any(p in (".", "..") for p in parts):
        errors.append(f"{label}: target không được chứa '.' hoặc '..'.")
        return None
    return "/".join(parts)


def count_toc_items(toc: dict[str, Any] | None) -> int:
    """Count total nodes in a normalized TOC object recursively."""
    if not isinstance(toc, dict):
        return 0
    items = toc.get("items")
    if not isinstance(items, list):
        return 0

    def _walk(nodes: list[Any]) -> int:
        total = 0
        for node in nodes:
            if not isinstance(node, dict):
                continue
            total += 1
            children = node.get("children")
            if isinstance(children, list):
                total += _walk(children)
        return total

    return _walk(items)


def parse_toc_json_field(raw_json: str | None) -> dict[str, Any] | None:
    """Safely parse a stored SQLite toc_json column."""
    if not raw_json:
        return None
    try:
        parsed = json.loads(raw_json)
        return parsed if isinstance(parsed, dict) else None
    except (ValueError, TypeError):
        return None


def validate_toc_data(
    raw: Any,
    *,
    fallback_title: str | None = None,
) -> dict[str, Any]:
    """Validate and normalize a single-document TOC JSON object (schema_version 1.0)."""
    errors: list[str] = []
    warnings: list[str] = []

    if not isinstance(raw, dict):
        return {
            "valid": False,
            "errors": ["Mục lục JSON phải là một object hợp lệ."],
            "warnings": warnings,
            "normalized": None,
        }

    schema_ver = raw.get("schema_version", TOC_SCHEMA_VERSION)
    if not isinstance(schema_ver, str) or schema_ver.strip() != TOC_SCHEMA_VERSION:
        errors.append(f'schema_version phải là "{TOC_SCHEMA_VERSION}".')

    title_val = raw.get("title")
    clean_title: str | None = None
    if title_val is not None:
        if not isinstance(title_val, str):
            errors.append("Trường title phải là chuỗi.")
        else:
            clean_title = title_val.strip()
            if len(clean_title) > 200:
                errors.append("Trường title không được dài quá 200 ký tự.")
            if not clean_title:
                clean_title = None
    if clean_title is None and fallback_title:
        clean_title = str(fallback_title).strip()[:200] or None

    clean_target = _validate_target_str(raw.get("target"), "root", errors)

    page_offset = raw.get("page_offset", 0)
    if page_offset is None:
        page_offset = 0
    if not _is_strict_int(page_offset) or not (PAGE_OFFSET_MIN <= page_offset <= PAGE_OFFSET_MAX):
        errors.append(
            f"Trường page_offset phải là số nguyên trong khoảng [{PAGE_OFFSET_MIN}, {PAGE_OFFSET_MAX}]."
        )
        page_offset = 0

    raw_items = raw.get("items")
    if not isinstance(raw_items, list) or len(raw_items) == 0:
        errors.append("Trường items bắt buộc và phải là mảng chứa ít nhất 1 mục lục.")
        return {
            "valid": False,
            "errors": errors,
            "warnings": warnings,
            "normalized": None,
        }

    seen_ids: dict[str, int] = {}
    total_nodes = 0

    def _alloc_id(preferred: str | None, fallback_text: str) -> str:
        base = preferred.strip() if isinstance(preferred, str) and preferred.strip() else _slugify(fallback_text)
        count = seen_ids.get(base, 0) + 1
        seen_ids[base] = count
        return base if count == 1 else f"{base}-{count}"

    def _walk_items(nodes: list[Any], depth: int, prefix: str) -> list[dict[str, Any]]:
        nonlocal total_nodes
        out: list[dict[str, Any]] = []
        if depth > MAX_TOC_DEPTH:
            errors.append(f"{prefix}: độ sâu mục lục vượt quá tối đa {MAX_TOC_DEPTH} cấp.")
            return out

        for idx, item in enumerate(nodes):
            label = f"{prefix}[{idx}]"
            total_nodes += 1
            if total_nodes > MAX_TOC_ITEMS:
                errors.append(f"Tổng số mục lục vượt quá giới hạn tối đa {MAX_TOC_ITEMS} mục.")
                break

            if not isinstance(item, dict):
                errors.append(f"{label}: mỗi mục lục phải là một object JSON.")
                continue

            item_title = item.get("title")
            if not isinstance(item_title, str) or not item_title.strip():
                errors.append(f"{label}: thiếu hoặc sai kiểu trường bắt buộc title.")
                continue
            item_title = item_title.strip()
            if len(item_title) > 240:
                errors.append(f"{label}: title không được dài quá 240 ký tự.")
                continue

            item_id_raw = item.get("id")
            if item_id_raw is not None and (not isinstance(item_id_raw, str) or len(item_id_raw.strip()) > 120):
                errors.append(f"{label}: id phải là chuỗi không quá 120 ký tự.")
                continue
            item_id = _alloc_id(item_id_raw, item_title)

            # Determine level: nested depth takes precedence; root flat list may specify level/depth 1..5
            raw_level = item.get("level", item.get("depth"))
            if raw_level is not None:
                if not _is_strict_int(raw_level) or not (1 <= raw_level <= MAX_TOC_DEPTH):
                    errors.append(f"{label}: level phải là số nguyên từ 1 đến {MAX_TOC_DEPTH}.")
                    continue
                eff_level = max(depth, raw_level) if depth > 1 else raw_level
            else:
                eff_level = depth

            norm_item: dict[str, Any] = {
                "id": item_id,
                "title": item_title,
                "level": eff_level,
            }

            if "page" in item and item["page"] is not None:
                pg = item["page"]
                if not _is_strict_int(pg) or not (1 <= pg <= MAX_PAGE_NO):
                    errors.append(f"{label}: page phải là số nguyên từ 1 đến {MAX_PAGE_NO}.")
                else:
                    norm_item["page"] = pg

            if "line" in item and item["line"] is not None:
                ln = item["line"]
                if not _is_strict_int(ln) or not (1 <= ln <= MAX_LINE_NO):
                    errors.append(f"{label}: line phải là số nguyên từ 1 đến {MAX_LINE_NO}.")
                else:
                    norm_item["line"] = ln

            for str_field, max_len in (("anchor", 160), ("heading", 240), ("match", 240)):
                if str_field in item and item[str_field] is not None:
                    val = item[str_field]
                    if not isinstance(val, str) or not val.strip():
                        errors.append(f"{label}: {str_field} phải là chuỗi không rỗng.")
                    elif len(val.strip()) > max_len:
                        errors.append(f"{label}: {str_field} không được dài quá {max_len} ký tự.")
                    else:
                        norm_item[str_field] = val.strip()

            note_raw = item.get("note", item.get("badge"))
            if note_raw is not None:
                if not isinstance(note_raw, str):
                    errors.append(f"{label}: note phải là chuỗi.")
                else:
                    note_clean = note_raw.strip()
                    if len(note_clean) > 160:
                        errors.append(f"{label}: note không được dài quá 160 ký tự.")
                    elif note_clean:
                        norm_item["note"] = note_clean

            children_raw = item.get("children")
            if children_raw is not None:
                if not isinstance(children_raw, list):
                    errors.append(f"{label}: children phải là mảng.")
                elif len(children_raw) > 0:
                    norm_children = _walk_items(children_raw, depth + 1, f"{label}.children")
                    if norm_children:
                        norm_item["children"] = norm_children

            out.append(norm_item)
        return out

    normalized_items = _walk_items(raw_items, 1, "items")
    if errors:
        return {
            "valid": False,
            "errors": errors,
            "warnings": warnings,
            "normalized": None,
        }

    normalized: dict[str, Any] = {
        "schema_version": TOC_SCHEMA_VERSION,
        "page_offset": page_offset,
        "items": normalized_items,
    }
    if clean_title is not None:
        normalized["title"] = clean_title
    if clean_target is not None:
        normalized["target"] = clean_target

    return {
        "valid": True,
        "errors": [],
        "warnings": warnings,
        "normalized": normalized,
    }


def validate_toc_file_data(
    raw: Any,
    *,
    fallback_title: str | None = None,
) -> dict[str, Any]:
    """Validate either a single-document TOC or a multi-document manifest (`documents`)."""
    if not isinstance(raw, dict):
        return {
            "valid": False,
            "kind": "single",
            "entries": [],
            "errors": ["Tệp mục lục JSON phải là một object hợp lệ."],
            "warnings": [],
        }

    if "documents" in raw:
        errors: list[str] = []
        warnings: list[str] = []
        entries: list[tuple[str, dict[str, Any]]] = []

        schema_ver = raw.get("schema_version", TOC_SCHEMA_VERSION)
        if not isinstance(schema_ver, str) or schema_ver.strip() != TOC_SCHEMA_VERSION:
            errors.append(f'schema_version phải là "{TOC_SCHEMA_VERSION}".')

        docs = raw.get("documents")
        pairs: list[tuple[Any, Any, str]] = []
        if isinstance(docs, dict):
            for k, v in docs.items():
                pairs.append((k, v, f'documents["{k}"]'))
        elif isinstance(docs, list):
            for idx, entry in enumerate(docs):
                if not isinstance(entry, dict):
                    errors.append(f"documents[{idx}]: phải là object có target và items.")
                    continue
                pairs.append((entry.get("target"), entry, f"documents[{idx}]"))
        else:
            errors.append("Trường documents phải là object map theo tên tệp hoặc mảng các mục lục.")

        if not pairs and not errors:
            errors.append("Trường documents không được để trống.")

        for raw_target, spec, label in pairs:
            target_errors: list[str] = []
            clean_target = _validate_target_str(raw_target, label, target_errors)
            if target_errors or not clean_target:
                errors.extend(target_errors or [f"{label}: thiếu target."])
                continue
            if not isinstance(spec, dict):
                errors.append(f"{label}: nội dung mục lục phải là object.")
                continue
            spec_with_target = dict(spec)
            spec_with_target["target"] = clean_target
            if "schema_version" not in spec_with_target:
                spec_with_target["schema_version"] = TOC_SCHEMA_VERSION
            res = validate_toc_data(spec_with_target, fallback_title=Path(clean_target).name)
            for w in res["warnings"]:
                warnings.append(f"{label}: {w}")
            if not res["valid"] or res["normalized"] is None:
                for e in res["errors"]:
                    errors.append(f"{label}: {e}")
                continue
            entries.append((clean_target, res["normalized"]))

        return {
            "valid": len(errors) == 0 and len(entries) > 0,
            "kind": "manifest",
            "entries": entries,
            "errors": errors,
            "warnings": warnings,
        }

    single = validate_toc_data(raw, fallback_title=fallback_title)
    if not single["valid"] or single["normalized"] is None:
        return {
            "valid": False,
            "kind": "single",
            "entries": [],
            "errors": single["errors"],
            "warnings": single["warnings"],
        }
    return {
        "valid": True,
        "kind": "single",
        "entries": [(single["normalized"].get("target"), single["normalized"])],
        "errors": [],
        "warnings": single["warnings"],
    }


def parse_and_validate_toc_input(
    *,
    toc: Any = None,
    raw_json: str | None = None,
    fallback_title: str | None = None,
) -> dict[str, Any]:
    """Parse API input (`toc` dict or `raw_json` text) and return normalized single-document TOC."""
    if raw_json is not None:
        raw_bytes = raw_json.encode("utf-8")
        if len(raw_bytes) > MAX_TOC_BYTES:
            raise ApiError("INVALID_INPUT", "Tệp mục lục JSON vượt quá giới hạn 1 MB.", status_code=400)
        try:
            payload = json.loads(raw_json)
        except json.JSONDecodeError as exc:
            raise ApiError(
                "INVALID_INPUT",
                f"JSON mục lục không hợp lệ tại dòng {exc.lineno}, cột {exc.colno}: {exc.msg}",
                status_code=400,
            ) from exc
    elif toc is not None:
        payload = toc
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        if len(encoded) > MAX_TOC_BYTES:
            raise ApiError("INVALID_INPUT", "Dữ liệu mục lục JSON vượt quá giới hạn 1 MB.", status_code=400)
    else:
        raise ApiError("INVALID_INPUT", "Vui lòng cung cấp dữ liệu mục lục JSON.", status_code=400)

    res = validate_toc_data(payload, fallback_title=fallback_title)
    if not res["valid"] or res["normalized"] is None:
        raise ApiError("INVALID_INPUT", "; ".join(res["errors"]), status_code=400)
    return res["normalized"]


def _scan_toc_files(scope_dirs: list[Path], courses_root: Path) -> list[Path]:
    found: list[Path] = []
    seen: set[Path] = set()
    root_resolved = courses_root.resolve()
    for base in scope_dirs:
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*")):
            if not path.is_file():
                continue
            try:
                rel_parts = path.resolve().relative_to(root_resolved).parts
            except ValueError:
                continue
            if any(part.startswith(".") or part == "_trash" for part in rel_parts):
                continue
            if not is_toc_filename(path.name):
                continue
            resolved = path.resolve()
            if resolved not in seen:
                seen.add(resolved)
                found.append(path)
    return found


def resolve_tocs_for_scope(
    scope_dirs: list[Path],
    candidate_files: list[Path],
    courses_root: Path,
) -> tuple[dict[str, tuple[dict[str, Any], str]], list[dict[str, str]], list[dict[str, str]]]:
    """Discover and match all TOC JSON files in `scope_dirs` to `candidate_files`.

    Returns `(matched_by_rel_path, errors, warnings)` where:
    - `matched_by_rel_path[doc_rel_posix] = (normalized_toc_dict, toc_rel_posix)`
    Matching priority per document:
    1. Dedicated sidecar with explicit `target`
    2. Dedicated full-filename sidecar (`<filename>.toc.json`)
    3. Dedicated stem sidecar (`<stem>.toc.json`)
    4. Folder manifest (`toc.json` / `_toc.json`) entry
    """
    errors: list[dict[str, str]] = []
    warnings: list[dict[str, str]] = []
    root_resolved = courses_root.resolve()

    # Build lookup indexes over candidate files
    by_rel_lower: dict[str, str] = {}
    by_dir_and_name_lower: dict[tuple[Path, str], str] = {}
    by_dir_and_stem_lower: dict[tuple[Path, str], list[tuple[str, Path]]] = {}
    by_name_lower_in_scope: dict[str, list[str]] = {}

    for cf in candidate_files:
        if not cf.is_file():
            continue
        cf_res = cf.resolve()
        try:
            rel_posix = cf_res.relative_to(root_resolved).as_posix()
        except ValueError:
            continue
        by_rel_lower[rel_posix.lower()] = rel_posix
        parent_res = cf_res.parent
        name_low = cf.name.lower()
        stem_low = cf.stem.lower()
        by_dir_and_name_lower[(parent_res, name_low)] = rel_posix
        by_dir_and_stem_lower.setdefault((parent_res, stem_low), []).append((rel_posix, cf_res))
        by_name_lower_in_scope.setdefault(name_low, []).append(rel_posix)

    def _resolve_target_path(toc_parent: Path, target_str: str) -> str | None:
        # Try relative to TOC file's parent directory first
        try:
            cand = (toc_parent / target_str).resolve()
            if cand.is_relative_to(root_resolved):
                rel = cand.relative_to(root_resolved).as_posix()
                if rel.lower() in by_rel_lower:
                    return by_rel_lower[rel.lower()]
        except OSError:
            pass
        # Fallback: materials/<target> under toc_parent (handy for lesson-level toc.json)
        try:
            cand_mat = (toc_parent / "materials" / target_str).resolve()
            if cand_mat.is_relative_to(root_resolved):
                rel = cand_mat.relative_to(root_resolved).as_posix()
                if rel.lower() in by_rel_lower:
                    return by_rel_lower[rel.lower()]
        except OSError:
            pass
        # Fallback: unique filename match within scope
        if "/" not in target_str:
            hits = by_name_lower_in_scope.get(target_str.lower(), [])
            if len(hits) == 1:
                return hits[0]
        return None

    # Track (priority_rank, toc_dict, toc_rel_posix) — lower rank wins
    best: dict[str, tuple[int, dict[str, Any], str]] = {}

    def _assign(doc_rel: str, rank: int, toc_dict: dict[str, Any], toc_rel: str) -> None:
        prev = best.get(doc_rel)
        if prev is None or rank < prev[0]:
            best[doc_rel] = (rank, toc_dict, toc_rel)

    toc_files = _scan_toc_files(scope_dirs, courses_root)
    for toc_path in toc_files:
        toc_res = toc_path.resolve()
        toc_rel = toc_res.relative_to(root_resolved).as_posix()
        toc_parent = toc_res.parent

        try:
            raw_bytes = toc_path.read_bytes()
        except OSError as exc:
            errors.append({"target": toc_rel, "message": f"Không đọc được tệp mục lục: {exc}"})
            continue

        if len(raw_bytes) > MAX_TOC_BYTES:
            errors.append({"target": toc_rel, "message": "Tệp mục lục JSON vượt quá giới hạn 1 MB."})
            continue

        try:
            raw_obj = json.loads(raw_bytes.decode("utf-8"))
        except Exception as exc:
            errors.append({"target": toc_rel, "message": f"Lỗi cú pháp JSON mục lục: {exc}"})
            continue

        val = validate_toc_file_data(raw_obj)
        for w in val["warnings"]:
            warnings.append({"target": toc_rel, "message": w})
        if not val["valid"]:
            for e in val["errors"]:
                errors.append({"target": toc_rel, "message": e})
            continue

        if val["kind"] == "manifest":
            for target_str, norm_toc in val["entries"]:
                matched_rel = _resolve_target_path(toc_parent, target_str)
                if matched_rel:
                    _assign(matched_rel, 4, norm_toc, toc_rel)
                else:
                    warnings.append(
                        {
                            "target": toc_rel,
                            "message": f'Không tìm thấy tài liệu khớp target "{target_str}" trong cùng thư mục.',
                        }
                    )
            continue

        # Single-document TOC file
        explicit_target, norm_toc = val["entries"][0]
        if explicit_target:
            matched_rel = _resolve_target_path(toc_parent, explicit_target)
            if matched_rel:
                _assign(matched_rel, 1, norm_toc, toc_rel)
            else:
                warnings.append(
                    {
                        "target": toc_rel,
                        "message": f'Không tìm thấy tài liệu khớp target "{explicit_target}".',
                    }
                )
            continue

        # No explicit target -> infer from sidecar name `<base>.toc.json`
        lower_name = toc_path.name.lower()
        if not lower_name.endswith(".toc.json"):
            warnings.append(
                {
                    "target": toc_rel,
                    "message": 'Tệp toc.json/_toc.json không có trường "target" hoặc "documents" nên không thể tự khớp.',
                }
            )
            continue

        base_name = toc_path.name[: -len(".toc.json")]
        base_low = base_name.lower()

        # Priority 2: exact full filename match (`GiaoTrinh.pdf.toc.json` -> `GiaoTrinh.pdf`)
        exact_rel = by_dir_and_name_lower.get((toc_parent, base_low))
        if exact_rel:
            _assign(exact_rel, 2, norm_toc, toc_rel)
            continue

        # Priority 3: stem match (`GiaoTrinh.toc.json` -> `GiaoTrinh.pdf` / `lecture.toc.json` -> `lecture.md`)
        stem_hits = by_dir_and_stem_lower.get((toc_parent, base_low), [])
        if len(stem_hits) == 1:
            _assign(stem_hits[0][0], 3, norm_toc, toc_rel)
            continue
        if len(stem_hits) > 1:
            stem_hits_sorted = sorted(
                stem_hits,
                key=lambda pair: (KIND_PREFERENCE_ORDER.get(pair[1].suffix.lower(), 9), pair[0]),
            )
            chosen_rel = stem_hits_sorted[0][0]
            _assign(chosen_rel, 3, norm_toc, toc_rel)
            warnings.append(
                {
                    "target": toc_rel,
                    "message": (
                        f'Nhiều tệp cùng tên gốc "{base_name}"; đã ưu tiên gắn cho "{Path(chosen_rel).name}". '
                        'Nên đặt tên "<ten-tep-day-du>.toc.json" hoặc khai báo trường "target".'
                    ),
                }
            )
            continue

        warnings.append(
            {
                "target": toc_rel,
                "message": f'Không tìm thấy tài liệu khớp "{base_name}" trong cùng thư mục.',
            }
        )

    matched = {rel: (entry[1], entry[2]) for rel, entry in best.items()}
    return matched, errors, warnings


def sidecar_path_for_file(file_abs: Path) -> Path:
    """Return canonical sidecar .toc.json path next to `file_abs`."""
    if file_abs.name.lower() == "lecture.md":
        return file_abs.parent / "lecture.toc.json"
    return file_abs.parent / f"{file_abs.name}.toc.json"


def write_toc_sidecar(toc_abs: Path, toc_dict: dict[str, Any]) -> None:
    """Atomically write pretty UTF-8 JSON sidecar file."""
    data = (json.dumps(toc_dict, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    write_bytes_atomic(toc_abs, data)
