"""Standardized API error types and FastAPI exception handlers."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class ApiError(Exception):
    """Domain error serialized as {"error": {"code": ..., "message": ...}}."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 400,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.extra = extra


def error_response(
    code: str,
    message: str,
    status_code: int,
    extra: dict[str, Any] | None = None,
) -> JSONResponse:
    content: dict[str, Any] = {"error": {"code": code, "message": message}}
    if extra:
        content.update(extra)
    return JSONResponse(status_code=status_code, content=content)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(_request: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc.code, exc.message, exc.status_code, extra=exc.extra)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
        first_err = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(x) for x in first_err.get("loc", ()))
        msg = first_err.get("msg", "Dữ liệu đầu vào không hợp lệ.")
        detail = f"Dữ liệu gửi lên không hợp lệ ({loc}: {msg}). Vui lòng kiểm tra lại các trường."
        return error_response("INVALID_INPUT", detail, 400)

    @app.exception_handler(HTTPException)
    async def handle_http_error(_request: Request, exc: HTTPException) -> JSONResponse:
        code_map = {
            400: "INVALID_INPUT",
            404: "NOT_FOUND",
            409: "CONFLICT",
        }
        code = code_map.get(exc.status_code, "INTERNAL" if exc.status_code >= 500 else "INVALID_INPUT")
        message = str(exc.detail) if exc.detail else "Yêu cầu không thể xử lý."
        return error_response(code, message, exc.status_code)

    @app.exception_handler(Exception)
    async def handle_unexpected_error(_request: Request, exc: Exception) -> JSONResponse:
        return error_response(
            "INTERNAL",
            f"Đã xảy ra lỗi hệ thống nội bộ ({type(exc).__name__}). Vui lòng thử lại sau.",
            500,
        )
