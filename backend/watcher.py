"""Rclone-FUSE-compatible Auto-Sync watcher with debounce and serialization lock.

Does NOT rely on inotify because files synced from Google Drive via rclone FUSE
do not emit inotify events inside the container.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
from pathlib import Path
from typing import Any, Callable, Literal, TypeVar

T = TypeVar("T")

from backend.config import get_settings
from backend.db import utc_now_iso
from backend.importer import import_courses
from backend.service import scan_reviews_dir

logger = logging.getLogger("lms_hub.watcher")

Fingerprint = tuple[tuple[str, int, int], ...]
MAX_SETTLE_ITERATIONS = 30


def _is_skipped_name(name: str) -> bool:
    lower = name.lower()
    if name.startswith("."):
        return True
    if lower.endswith(".tmp") or ".tmp." in lower:
        return True
    if lower.endswith(".imported.json"):
        return True
    return False


def scan_tree_fingerprint(
    root: Path,
    *,
    mode: Literal["courses", "reviews"],
) -> Fingerprint:
    """Walk directory tree with os.scandir and return sorted (rel_path, size, mtime_ns) tuples."""
    if not root.exists():
        return ()
    if not root.is_dir():
        raise OSError(f"Đường dẫn không phải thư mục: {root}")

    entries: list[tuple[str, int, int]] = []
    stack: list[tuple[Path, str]] = [(root, "")]

    while stack:
        current_dir, prefix = stack.pop()
        with os.scandir(current_dir) as it:
            for entry in it:
                name = entry.name
                if _is_skipped_name(name):
                    continue
                rel = f"{prefix}/{name}" if prefix else name
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if mode == "courses" and prefix == "" and name == "_trash":
                            continue
                        stack.append((Path(entry.path), rel))
                    elif entry.is_file(follow_symlinks=False):
                        if mode == "reviews" and not name.lower().endswith(".review.json"):
                            continue
                        st = entry.stat(follow_symlinks=False)
                        entries.append((rel, int(st.st_size), int(st.st_mtime_ns)))
                except OSError:
                    # Re-raise if root itself vanished or permissions broke; ignore transient vanished child.
                    if not root.exists():
                        raise
                    continue

    entries.sort()
    return tuple(entries)


def scan_drive_fingerprints(drive_dir: Path) -> tuple[Fingerprint, Fingerprint]:
    """Check drive_dir accessibility and return (courses_fp, reviews_fp)."""
    # Touch root with os.scandir first so missing/unreadable mount raises OSError immediately.
    with os.scandir(drive_dir) as it:
        for _ in it:
            break
    courses_fp = scan_tree_fingerprint(drive_dir / "courses", mode="courses")
    reviews_fp = scan_tree_fingerprint(drive_dir / "reviews", mode="reviews")
    return courses_fp, reviews_fp


def _format_num(val: float) -> int | float:
    return int(val) if float(val).is_integer() else round(float(val), 3)


def _compact_courses_result(res: dict[str, Any]) -> dict[str, Any]:
    return {
        "subjects": int(res.get("subjects", 0)),
        "lessons": int(res.get("lessons", 0)),
        "questions": int(res.get("questions", 0)),
        "resources": int(res.get("resources", 0)),
        "changed": bool(res.get("changed", False)),
        "errors_count": len(res.get("errors") or []),
        "warnings_count": len(res.get("warnings") or []),
        "duration_ms": int(res.get("duration_ms", 0)),
    }


def _compact_reviews_result(res: dict[str, Any]) -> dict[str, Any]:
    return {
        "scanned": int(res.get("scanned", 0)),
        "imported": int(res.get("imported", 0)),
        "skipped": int(res.get("skipped", 0)),
        "errors_count": len(res.get("errors") or []),
    }


class AutoSyncManager:
    """Coordinates background FUSE polling, debouncing, and serialized manual/auto sync."""

    def __init__(self) -> None:
        settings = get_settings()
        self.enabled: bool = settings.auto_sync_enabled
        self.interval_sec: float = settings.auto_sync_interval_sec
        self.debounce_sec: float = settings.auto_sync_debounce_sec

        self.running: bool = False
        self.sync_version: int = 0
        self.last_sync_at: str | None = None
        self.last_trigger: str | None = None
        self.last_courses_result: dict[str, Any] | None = None
        self.last_reviews_result: dict[str, Any] | None = None
        self.last_error: str | None = None

        self._committed_courses_fp: Fingerprint = ()
        self._committed_reviews_fp: Fingerprint = ()
        self._thread_lock = threading.Lock()
        self._async_lock: asyncio.Lock | None = None
        self._stop_event: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None
        self._last_logged_error: str | None = None

    def _ensure_async_primitives(self) -> tuple[asyncio.Lock, asyncio.Event]:
        if self._async_lock is None:
            self._async_lock = asyncio.Lock()
        if self._stop_event is None:
            self._stop_event = asyncio.Event()
        return self._async_lock, self._stop_event

    async def start(self) -> None:
        """Start background watcher task if enabled."""
        settings = get_settings()
        self.enabled = settings.auto_sync_enabled
        self.interval_sec = settings.auto_sync_interval_sec
        self.debounce_sec = settings.auto_sync_debounce_sec

        # Create fresh asyncio primitives bound to the current lifespan event loop.
        self._async_lock = asyncio.Lock()
        self._stop_event = asyncio.Event()
        self._last_logged_error = None

        if not self.enabled:
            self.running = False
            self._task = None
            return

        self.running = True
        self._task = asyncio.create_task(self._poll_loop(), name="lms-auto-sync")

    async def stop(self) -> None:
        """Stop background watcher cleanly."""
        self.running = False
        if self._stop_event is not None:
            self._stop_event.set()
        if self._task is not None:
            try:
                await asyncio.wait_for(self._task, timeout=5.0)
            except asyncio.TimeoutError:
                self._task.cancel()
                try:
                    await self._task
                except asyncio.CancelledError:
                    pass
            except asyncio.CancelledError:
                pass
            finally:
                self._task = None

    def _sync_courses_blocking(self) -> tuple[dict[str, Any], Fingerprint | None]:
        with self._thread_lock:
            result = import_courses()
            fp: Fingerprint | None = None
            try:
                fp = scan_tree_fingerprint(get_settings().drive_dir / "courses", mode="courses")
            except OSError:
                pass
            return result, fp

    def _sync_reviews_blocking(self) -> tuple[dict[str, Any], Fingerprint | None]:
        with self._thread_lock:
            result = scan_reviews_dir()
            fp: Fingerprint | None = None
            try:
                fp = scan_tree_fingerprint(get_settings().drive_dir / "reviews", mode="reviews")
            except OSError:
                pass
            return result, fp

    async def run_courses_sync(self, *, trigger: str = "manual") -> dict[str, Any]:
        """Run serialized courses import, updating status and sync_version if changed."""
        lock, _ = self._ensure_async_primitives()
        async with lock:
            result, new_fp = await asyncio.to_thread(self._sync_courses_blocking)
            self.last_sync_at = utc_now_iso()
            self.last_trigger = trigger
            self.last_courses_result = _compact_courses_result(result)
            if new_fp is not None:
                self._committed_courses_fp = new_fp
            if result.get("changed"):
                self.sync_version += 1
            return result

    async def run_reviews_sync(self, *, trigger: str = "manual") -> dict[str, Any]:
        """Run serialized reviews scan, updating status and sync_version if imported > 0."""
        lock, _ = self._ensure_async_primitives()
        async with lock:
            result, new_fp = await asyncio.to_thread(self._sync_reviews_blocking)
            self.last_sync_at = utc_now_iso()
            self.last_trigger = trigger
            self.last_reviews_result = _compact_reviews_result(result)
            if new_fp is not None:
                self._committed_reviews_fp = new_fp
            if int(result.get("imported", 0)) > 0:
                self.sync_version += 1
            return result

    async def run_library_mutation(self, fn: Callable[[], T]) -> T:
        """Run a library write/rename/delete/restore under the shared sync lock and refresh courses fp."""
        lock, _ = self._ensure_async_primitives()
        async with lock:
            def _exec() -> tuple[T, Fingerprint | None]:
                with self._thread_lock:
                    res = fn()
                    fp: Fingerprint | None = None
                    try:
                        fp = scan_tree_fingerprint(get_settings().drive_dir / "courses", mode="courses")
                    except OSError:
                        pass
                    return res, fp

            result, new_fp = await asyncio.to_thread(_exec)
            if new_fp is not None:
                self._committed_courses_fp = new_fp
            self.last_sync_at = utc_now_iso()
            self.last_trigger = "manual"
            self.sync_version += 1
            return result

    async def _sleep_interruptible(self, seconds: float) -> bool:
        """Sleep up to `seconds`; return True if stop was requested."""
        _, stop_event = self._ensure_async_primitives()
        if seconds <= 0:
            return stop_event.is_set()
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=seconds)
            return True
        except asyncio.TimeoutError:
            return stop_event.is_set()

    async def _poll_loop(self) -> None:
        _, stop_event = self._ensure_async_primitives()
        try:
            while not stop_event.is_set():
                drive_dir = get_settings().drive_dir
                try:
                    courses_fp, reviews_fp = await asyncio.to_thread(scan_drive_fingerprints, drive_dir)
                except OSError as exc:
                    err_msg = f"Không đọc được thư mục Drive ({drive_dir}): {exc}"
                    self.last_error = err_msg
                    if self._last_logged_error != err_msg:
                        logger.warning("Auto-Sync mount error: %s", err_msg)
                        self._last_logged_error = err_msg
                    if await self._sleep_interruptible(self.interval_sec):
                        break
                    continue
                except Exception as exc:
                    err_msg = f"Lỗi quét Auto-Sync ({type(exc).__name__}): {exc}"
                    self.last_error = err_msg
                    logger.warning("Auto-Sync unexpected scan error: %s", err_msg)
                    if await self._sleep_interruptible(self.interval_sec):
                        break
                    continue

                if self.last_error is not None:
                    self.last_error = None
                    self._last_logged_error = None

                courses_dirty = courses_fp != self._committed_courses_fp
                reviews_dirty = reviews_fp != self._committed_reviews_fp

                if not courses_dirty and not reviews_dirty:
                    if await self._sleep_interruptible(self.interval_sec):
                        break
                    continue

                # Debounce / settle loop: ensure files stopped changing before syncing.
                pending_courses = courses_fp
                pending_reviews = reviews_fp
                settled = True
                if self.debounce_sec > 0:
                    settled = False
                    for _ in range(MAX_SETTLE_ITERATIONS):
                        if await self._sleep_interruptible(self.debounce_sec):
                            return
                        try:
                            next_courses, next_reviews = await asyncio.to_thread(
                                scan_drive_fingerprints, drive_dir
                            )
                        except OSError as exc:
                            self.last_error = f"Không đọc được thư mục Drive khi debounce: {exc}"
                            settled = False
                            break

                        courses_stable = (not courses_dirty) or (next_courses == pending_courses)
                        reviews_stable = (not reviews_dirty) or (next_reviews == pending_reviews)
                        if courses_stable and reviews_stable:
                            settled = True
                            break

                        pending_courses = next_courses
                        pending_reviews = next_reviews
                        courses_dirty = pending_courses != self._committed_courses_fp
                        reviews_dirty = pending_reviews != self._committed_reviews_fp
                        if not courses_dirty and not reviews_dirty:
                            settled = False
                            break

                if not settled:
                    if await self._sleep_interruptible(self.interval_sec):
                        break
                    continue

                # Re-check against committed fingerprints in case manual sync already handled it.
                if pending_courses != self._committed_courses_fp:
                    try:
                        await self.run_courses_sync(trigger="auto")
                    except Exception as exc:
                        self.last_error = f"Lỗi Auto-Sync courses: {exc}"
                        logger.warning("Auto-Sync courses failed: %s", exc)
                        self._committed_courses_fp = pending_courses

                if pending_reviews != self._committed_reviews_fp:
                    try:
                        await self.run_reviews_sync(trigger="auto")
                    except Exception as exc:
                        self.last_error = f"Lỗi Auto-Sync reviews: {exc}"
                        logger.warning("Auto-Sync reviews failed: %s", exc)
                        self._committed_reviews_fp = pending_reviews

                if await self._sleep_interruptible(self.interval_sec):
                    break
        finally:
            self.running = False

    def get_status(self) -> dict[str, Any]:
        return {
            "enabled": self.enabled,
            "running": self.running and (self._task is not None and not self._task.done()),
            "interval_sec": _format_num(self.interval_sec),
            "debounce_sec": _format_num(self.debounce_sec),
            "sync_version": self.sync_version,
            "last_sync_at": self.last_sync_at,
            "last_trigger": self.last_trigger,
            "last_courses_result": self.last_courses_result,
            "last_reviews_result": self.last_reviews_result,
            "last_error": self.last_error,
        }
