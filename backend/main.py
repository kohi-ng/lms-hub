"""FastAPI entrypoint for lms-hub."""

from __future__ import annotations

import shutil
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse

from backend.config import APP_NAME, APP_VERSION, DB_PATH, FRONTEND_DIR, GIT_SHA, IMAGE_TAG
from backend.db import check_db_health, get_subject_by_code, init_db, list_subjects


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="LMS Hub API",
    version=APP_VERSION,
    description="Multi-subject learning & homework hub backend (FastAPI + SQLite WAL).",
    lifespan=lifespan,
)


def _disk_metrics() -> dict[str, Any]:
    target = DB_PATH.parent if DB_PATH.parent.exists() else DB_PATH.anchor
    usage = shutil.disk_usage(target)
    gb = 1024**3
    used_percent = round((usage.used / usage.total) * 100, 1) if usage.total else 0.0
    return {
        "path": str(DB_PATH.parent),
        "total_gb": round(usage.total / gb, 2),
        "used_gb": round(usage.used / gb, 2),
        "free_gb": round(usage.free / gb, 2),
        "used_percent": used_percent,
    }


@app.get("/api/health")
def api_health() -> JSONResponse:
    now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    disk = _disk_metrics()
    try:
        db_info = check_db_health()
        payload = {
            "status": "ok",
            "service": APP_NAME,
            "timestamp_utc": now_utc,
            "app_version": APP_VERSION,
            "image_version": IMAGE_TAG,
            "git_sha": GIT_SHA,
            "database": db_info,
            "disk": disk,
        }
        return JSONResponse(status_code=200, content=payload)
    except Exception as exc:  # pragma: no cover
        payload = {
            "status": "error",
            "service": APP_NAME,
            "timestamp_utc": now_utc,
            "app_version": APP_VERSION,
            "image_version": IMAGE_TAG,
            "git_sha": GIT_SHA,
            "database": {
                "status": "error",
                "path": str(DB_PATH),
                "detail": str(exc),
            },
            "disk": disk,
        }
        return JSONResponse(status_code=503, content=payload)


@app.get("/api/subjects")
def api_subjects(status: str | None = Query(default=None)) -> dict[str, Any]:
    items = list_subjects(status=status)
    return {
        "count": len(items),
        "subjects": items,
    }


@app.get("/api/subjects/{code}")
def api_subject_detail(code: str) -> dict[str, Any]:
    item = get_subject_by_code(code)
    if item is None:
        raise HTTPException(status_code=404, detail=f"Subject '{code}' not found")
    return item


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
def serve_index() -> FileResponse:
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.is_file():
        raise HTTPException(status_code=404, detail="Frontend index.html not found")
    return FileResponse(index_path, headers={"Cache-Control": "no-cache"})
