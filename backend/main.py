"""FastAPI entrypoint for lms-hub v2."""

from __future__ import annotations

import shutil
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from backend.boards import get_board, put_board, upload_board_images
from backend.config import get_settings
from backend.db import check_db_health, check_drive_writable, init_db, list_subjects
from backend.errors import ApiError, register_error_handlers
from backend.files import resolve_safe_file
from backend.library import (
    create_library_note,
    delete_lesson_lecture_toc,
    delete_resource_toc,
    get_lesson_lecture_toc,
    get_resource_toc,
    patch_library_item,
    query_library,
    restore_library_item,
    save_lesson_lecture_toc,
    save_resource_toc,
    soft_delete_library_item,
    upload_library_files,
)
from backend.schemas import (
    CheckAnswerRequest,
    CreateAttemptRequest,
    CreateLibraryNoteRequest,
    PatchLibraryRequest,
    PutBoardRequest,
    PutTocRequest,
    ReviewAttemptRequest,
    SaveAnswerRequest,
    StudentLessonResponse,
    SubmitAttemptRequest,
)
from backend.service import (
    check_mcq_answer,
    create_or_resume_attempt,
    delete_attachment,
    get_attempt_detail,
    get_attempt_package,
    get_continue_attempt,
    get_lesson_history,
    get_student_lesson,
    get_subject_detail,
    get_sync_logs,
    import_review,
    list_library,
    retry_export,
    save_answer,
    submit_attempt,
    upload_attachment,
)
from backend.watcher import AutoSyncManager


class StripPrefixMiddleware:
    """ASGI middleware stripping optional /lms subpath prefix so routes work with or without it."""

    def __init__(self, app: ASGIApp, prefix: str = "/lms") -> None:
        self.app = app
        self.prefix = prefix.rstrip("/")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            path: str = scope.get("path", "")
            if path == self.prefix or path.startswith(self.prefix + "/"):
                new_path = path[len(self.prefix) :] or "/"
                scope = dict(scope)
                scope["path"] = new_path
                raw_path = scope.get("raw_path")
                if isinstance(raw_path, (bytes, bytearray)):
                    prefix_bytes = self.prefix.encode("latin-1")
                    if raw_path == prefix_bytes or raw_path.startswith(prefix_bytes + b"/"):
                        scope["raw_path"] = raw_path[len(prefix_bytes) :] or b"/"
        await self.app(scope, receive, send)


@asynccontextmanager
async def lifespan(fastapi_app: FastAPI):
    init_db()
    sync_manager = AutoSyncManager()
    fastapi_app.state.sync_manager = sync_manager
    await sync_manager.start()
    try:
        yield
    finally:
        await sync_manager.stop()


def _disk_metrics(db_path: Path) -> dict[str, Any]:
    target = db_path.parent if db_path.parent.exists() else Path(db_path.anchor or "/")
    usage = shutil.disk_usage(target)
    gb = 1024**3
    used_percent = round((usage.used / usage.total) * 100, 1) if usage.total else 0.0
    return {
        "path": str(db_path.parent),
        "total_gb": round(usage.total / gb, 2),
        "used_gb": round(usage.used / gb, 2),
        "free_gb": round(usage.free / gb, 2),
        "used_percent": used_percent,
    }


def create_app() -> FastAPI:
    settings = get_settings()
    fastapi_app = FastAPI(
        title="LMS Hub API",
        version=settings.app_version,
        description="Multi-subject learning & homework hub backend (FastAPI + SQLite WAL).",
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        redoc_url=None,
        lifespan=lifespan,
    )
    register_error_handlers(fastapi_app)
    fastapi_app.add_middleware(StripPrefixMiddleware, prefix="/lms")

    @fastapi_app.get("/api/health")
    def api_health() -> JSONResponse:
        cfg = get_settings()
        now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        disk = _disk_metrics(cfg.db_path)
        drive_writable = check_drive_writable(cfg.drive_dir)
        try:
            db_info = check_db_health(cfg.db_path)
            payload = {
                "status": "ok",
                "db_ok": True,
                "drive_writable": drive_writable,
                "version": cfg.app_version,
                "service": cfg.app_name,
                "timestamp_utc": now_utc,
                "app_version": cfg.app_version,
                "image_version": cfg.image_tag,
                "git_sha": cfg.git_sha,
                "database": db_info,
                "disk": disk,
            }
            return JSONResponse(status_code=200, content=payload)
        except Exception as exc:  # pragma: no cover
            payload = {
                "status": "error",
                "db_ok": False,
                "drive_writable": drive_writable,
                "version": cfg.app_version,
                "service": cfg.app_name,
                "timestamp_utc": now_utc,
                "app_version": cfg.app_version,
                "image_version": cfg.image_tag,
                "git_sha": cfg.git_sha,
                "database": {
                    "status": "error",
                    "path": str(cfg.db_path),
                    "detail": str(exc),
                },
                "disk": disk,
            }
            return JSONResponse(status_code=503, content=payload)

    @fastapi_app.get("/api/subjects")
    def api_subjects(include_inactive: bool = Query(default=False)) -> dict[str, Any]:
        items = list_subjects(active_only=not include_inactive)
        return {
            "count": len(items),
            "subjects": items,
            "continue_attempt": get_continue_attempt(),
        }

    @fastapi_app.get("/api/subjects/{subject_id}")
    def api_subject_detail(subject_id: str) -> dict[str, Any]:
        return get_subject_detail(subject_id)

    @fastapi_app.get("/api/lessons/{subject_id}/{code}", response_model=StudentLessonResponse)
    def api_lesson_detail(subject_id: str, code: str) -> StudentLessonResponse:
        return get_student_lesson(subject_id, code)

    @fastapi_app.get("/api/lessons/{subject_id}/{code}/history")
    def api_lesson_history(subject_id: str, code: str) -> dict[str, Any]:
        return get_lesson_history(subject_id, code)

    @fastapi_app.get("/api/lessons/{subject_id}/{code}/lecture/toc")
    def api_get_lecture_toc(subject_id: str, code: str) -> dict[str, Any]:
        return get_lesson_lecture_toc(subject_id, code)

    @fastapi_app.put("/api/lessons/{subject_id}/{code}/lecture/toc")
    async def api_put_lecture_toc(
        request: Request,
        subject_id: str,
        code: str,
        body: PutTocRequest,
    ) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: save_lesson_lecture_toc(subject_id, code, toc=body.toc, raw_json=body.raw_json)
        )

    @fastapi_app.delete("/api/lessons/{subject_id}/{code}/lecture/toc")
    async def api_delete_lecture_toc(request: Request, subject_id: str, code: str) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: delete_lesson_lecture_toc(subject_id, code)
        )

    @fastapi_app.post("/api/attempts")
    def api_create_attempt(body: CreateAttemptRequest) -> dict[str, Any]:
        return create_or_resume_attempt(
            lesson_key=body.lesson_key,
            mode=body.mode,
            time_limit_sec=body.time_limit_sec,
            force_new=body.force_new,
        )

    @fastapi_app.get("/api/attempts/{attempt_id}")
    def api_get_attempt(attempt_id: int) -> dict[str, Any]:
        return get_attempt_detail(attempt_id)

    @fastapi_app.put("/api/attempts/{attempt_id}/answers/{qid}")
    def api_save_answer(attempt_id: int, qid: str, body: SaveAnswerRequest) -> dict[str, Any]:
        return save_answer(
            attempt_id=attempt_id,
            qid=qid,
            choice_key=body.choice_key,
            text_answer=body.text_answer,
            elapsed_sec=body.elapsed_sec,
        )

    @fastapi_app.post("/api/attempts/{attempt_id}/answers/{qid}/check")
    def api_check_answer(
        attempt_id: int,
        qid: str,
        body: CheckAnswerRequest | None = None,
    ) -> dict[str, Any]:
        return check_mcq_answer(
            attempt_id=attempt_id,
            qid=qid,
            choice_key=body.choice_key if body else None,
        )

    @fastapi_app.post("/api/attempts/{attempt_id}/answers/{qid}/attachments")
    def api_upload_attachment(
        attempt_id: int,
        qid: str,
        file: UploadFile = File(...),
    ) -> dict[str, Any]:
        try:
            return upload_attachment(
                attempt_id=attempt_id,
                qid=qid,
                file_stream=file.file,
            )
        finally:
            file.file.close()

    @fastapi_app.delete("/api/attachments/{attachment_id}")
    def api_delete_attachment(attachment_id: int) -> dict[str, Any]:
        return delete_attachment(attachment_id)

    @fastapi_app.get("/api/attempts/{attempt_id}/answers/{qid}/board")
    def api_get_board(attempt_id: int, qid: str) -> dict[str, Any]:
        return get_board(attempt_id=attempt_id, qid=qid)

    @fastapi_app.put("/api/attempts/{attempt_id}/answers/{qid}/board")
    def api_put_board(attempt_id: int, qid: str, body: PutBoardRequest) -> dict[str, Any]:
        return put_board(
            attempt_id=attempt_id,
            qid=qid,
            base_rev=body.base_rev,
            doc=body.doc,
        )

    @fastapi_app.post("/api/attempts/{attempt_id}/answers/{qid}/board/images")
    async def api_upload_board_images(
        attempt_id: int,
        qid: str,
        request: Request,
    ) -> dict[str, Any]:
        form = await request.form()
        raw_rev = form.get("rev")
        raw_page_count = form.get("page_count")
        try:
            rev = int(str(raw_rev))
            page_count = int(str(raw_page_count))
        except (TypeError, ValueError) as exc:
            raise ApiError("INVALID_INPUT", "Thiếu hoặc sai kiểu trường rev / page_count.", status_code=400) from exc

        uploads: list[UploadFile] = []
        try:
            for idx in range(1, page_count + 1):
                item = form.get(f"page_{idx}")
                if not isinstance(item, UploadFile) and not hasattr(item, "file"):
                    raise ApiError("INVALID_INPUT", f"Thiếu tệp ảnh page_{idx}.", status_code=400)
                uploads.append(item)  # type: ignore[arg-type]
            return upload_board_images(
                attempt_id=attempt_id,
                qid=qid,
                rev=rev,
                page_count=page_count,
                page_streams=[u.file for u in uploads],
            )
        finally:
            for u in uploads:
                try:
                    u.file.close()
                except Exception:
                    pass

    @fastapi_app.post("/api/attempts/{attempt_id}/submit")
    def api_submit_attempt(
        attempt_id: int,
        body: SubmitAttemptRequest | None = None,
    ) -> dict[str, Any]:
        return submit_attempt(
            attempt_id=attempt_id,
            elapsed_sec=body.elapsed_sec if body else None,
        )

    @fastapi_app.get("/api/attempts/{attempt_id}/package")
    def api_get_package(attempt_id: int) -> dict[str, Any]:
        return get_attempt_package(attempt_id)

    @fastapi_app.post("/api/attempts/{attempt_id}/export/retry")
    def api_retry_export(attempt_id: int) -> dict[str, Any]:
        return retry_export(attempt_id)

    @fastapi_app.post("/api/attempts/{attempt_id}/review")
    def api_review_attempt(attempt_id: int, body: ReviewAttemptRequest) -> dict[str, Any]:
        return import_review(
            attempt_id=attempt_id,
            mode=body.mode,
            raw_text=body.raw_text,
            manual=body.manual,
            source="paste",
        )

    @fastapi_app.post("/api/sync/courses")
    async def api_sync_courses(request: Request) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_courses_sync(trigger="manual")

    @fastapi_app.post("/api/sync/reviews")
    async def api_sync_reviews(request: Request) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_reviews_sync(trigger="manual")

    @fastapi_app.get("/api/sync/status")
    def api_sync_status(request: Request) -> dict[str, Any]:
        return request.app.state.sync_manager.get_status()

    @fastapi_app.get("/api/sync/logs")
    def api_sync_logs(limit: int = Query(default=100, ge=1, le=500)) -> dict[str, Any]:
        return {"logs": get_sync_logs(limit=limit)}

    @fastapi_app.get("/api/library")
    def api_library(
        scope: str | None = Query(default=None),
        subject_id: str | None = Query(default=None),
        lesson_code: str | None = Query(default=None),
        lesson_key: str | None = Query(default=None),
        with_parents: bool = Query(default=False),
        kind: str | None = Query(default=None),
        q: str | None = Query(default=None),
        include_trashed: bool = Query(default=False),
    ) -> dict[str, Any]:
        return query_library(
            scope=scope,
            subject_id=subject_id,
            lesson_code=lesson_code,
            lesson_key=lesson_key,
            with_parents=with_parents,
            kind=kind,
            q=q,
            include_trashed=include_trashed,
        )

    @fastapi_app.post("/api/library/upload")
    async def api_library_upload(
        request: Request,
        file: list[UploadFile] = File(...),
        scope: str = Form(...),
        subject_id: str | None = Form(default=None),
        lesson_code: str | None = Form(default=None),
        title: str | None = Form(default=None),
    ) -> dict[str, Any]:
        try:
            file_pairs = [(u.filename or "file", u.file) for u in file]
            return await request.app.state.sync_manager.run_library_mutation(
                lambda: upload_library_files(
                    files=file_pairs,
                    scope=scope,
                    subject_id=subject_id,
                    lesson_code=lesson_code,
                    title=title,
                )
            )
        finally:
            for u in file:
                try:
                    u.file.close()
                except Exception:
                    pass

    @fastapi_app.post("/api/library/notes")
    async def api_library_create_note(
        request: Request,
        body: CreateLibraryNoteRequest,
    ) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: create_library_note(
                scope=body.scope,
                subject_id=body.subject_id,
                lesson_code=body.lesson_code,
                title=body.title,
                content_md=body.content_md,
            )
        )

    @fastapi_app.patch("/api/library/{resource_id}")
    async def api_library_patch(
        request: Request,
        resource_id: int,
        body: PatchLibraryRequest,
    ) -> dict[str, Any]:
        has_display_title = "display_title" in body.model_fields_set
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: patch_library_item(
                resource_id,
                display_title=body.display_title,
                has_display_title=has_display_title,
                is_default=body.is_default,
            )
        )

    @fastapi_app.delete("/api/library/{resource_id}")
    async def api_library_delete(request: Request, resource_id: int) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: soft_delete_library_item(resource_id)
        )

    @fastapi_app.post("/api/library/{resource_id}/restore")
    async def api_library_restore(request: Request, resource_id: int) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: restore_library_item(resource_id)
        )

    @fastapi_app.get("/api/library/{resource_id}/toc")
    def api_get_resource_toc(resource_id: int) -> dict[str, Any]:
        return get_resource_toc(resource_id)

    @fastapi_app.put("/api/library/{resource_id}/toc")
    async def api_put_resource_toc(
        request: Request,
        resource_id: int,
        body: PutTocRequest,
    ) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: save_resource_toc(resource_id, toc=body.toc, raw_json=body.raw_json)
        )

    @fastapi_app.delete("/api/library/{resource_id}/toc")
    async def api_delete_resource_toc(request: Request, resource_id: int) -> dict[str, Any]:
        return await request.app.state.sync_manager.run_library_mutation(
            lambda: delete_resource_toc(resource_id)
        )

    @fastapi_app.get("/api/files/{rel_path:path}")
    def api_get_file(rel_path: str) -> FileResponse:
        cfg = get_settings()
        resolved, media_type, headers = resolve_safe_file(cfg.drive_dir, rel_path)
        return FileResponse(resolved, media_type=media_type, headers=headers)

    # Static frontend serving (index + assets under frontend/)
    @fastapi_app.get("/", include_in_schema=False)
    @fastapi_app.get("/index.html", include_in_schema=False)
    def serve_index() -> FileResponse:
        index_path = get_settings().frontend_dir / "index.html"
        if not index_path.is_file():
            raise ApiError("NOT_FOUND", "Không tìm thấy tệp giao diện index.html.", status_code=404)
        return FileResponse(index_path, headers={"Cache-Control": "no-cache"})

    @fastapi_app.get("/{asset_path:path}", include_in_schema=False)
    def serve_frontend_asset(asset_path: str) -> FileResponse:
        if asset_path == "api" or asset_path.startswith("api/"):
            raise ApiError("NOT_FOUND", f"Không tìm thấy endpoint '/{asset_path}'.", status_code=404)
        if not asset_path or "\x00" in asset_path or "\\" in asset_path:
            raise ApiError("NOT_FOUND", "Không tìm thấy tài nguyên.", status_code=404)

        frontend_root = get_settings().frontend_dir.resolve()
        candidate = (frontend_root / asset_path).resolve()
        if not candidate.is_relative_to(frontend_root) or not candidate.is_file():
            raise ApiError("NOT_FOUND", "Không tìm thấy tài nguyên tĩnh.", status_code=404)

        cache_ctrl = "public, max-age=86400" if asset_path.startswith("vendor/") else "no-cache"
        return FileResponse(candidate, headers={"Cache-Control": cache_ctrl})

    return fastapi_app


app = create_app()
