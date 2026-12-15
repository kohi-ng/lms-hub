# Hợp đồng REST API — `lms-hub` v2 (đóng băng từ cuối Phase 3)

Tài liệu tương tác OpenAPI: `/api/docs` (và `/lms/api/docs`).
Mọi endpoint hỗ trợ đồng thời tiền tố `/api/...` và `/lms/api/...` nhờ ASGI middleware `StripPrefixMiddleware`.

## Định dạng lỗi thống nhất

Mọi lỗi API trả JSON:

```json
{
  "error": {
    "code": "NOT_FOUND | INVALID_INPUT | IMPORT_INVALID | CONFLICT | INTERNAL",
    "message": "Thông báo tiếng Việt nêu rõ chuyện gì xảy ra và bước tiếp theo."
  }
}
```

## Danh sách Endpoint

### 1. `GET /api/health`
Kiểm tra sức khỏe ứng dụng, SQLite WAL và quyền ghi `/app/drive_data`.
- **200 OK**:
```json
{
  "status": "ok",
  "db_ok": true,
  "drive_writable": true,
  "version": "2.0.0",
  "service": "lms-hub",
  "timestamp_utc": "2026-12-15T09:00:00Z",
  "app_version": "2.0.0",
  "image_version": "local-dev",
  "git_sha": "dev",
  "database": {
    "status": "ok",
    "path": "/app/data/lms.db",
    "journal_mode": "wal",
    "size_bytes": 49152,
    "subjects_count": 1,
    "lessons_count": 1,
    "attempts_count": 0
  },
  "disk": { "path": "/app/data", "total_gb": 18.33, "used_gb": 7.2, "free_gb": 11.13, "used_percent": 39.3 }
}
```

### 2. `GET /api/subjects`
Danh sách môn học (kèm thống kê từ `v_subject_stats` và thẻ `continue_attempt` gần nhất đang `in_progress`/`awaiting_review`).
- Query: `include_inactive=false`
- **200 OK**: `{ "count": 1, "subjects": [{ "id", "code", "title", "name", "description", "color", "sort_order", "active", "total_lessons", "completed_lessons", "avg_score_pct" }], "continue_attempt": { ... } | null }`

### 3. `GET /api/subjects/{subject_id}`
Chi tiết môn, danh sách bài + tiến độ (`v_lesson_progress`, `display_status`, `questions_count`, `latest_attempt`), và thư viện tầng 1–2 (`library.global`, `library.subject`).

### 4. `GET /api/lessons/{subject_id}/{code}`
Chi tiết bài học cho **HỌC SINH** (model danh sách trắng `StudentLessonResponse`).
- **Bảo mật**: tuyệt đối KHÔNG chứa `correct_key`, `is_correct`, `explanation_md`, `reference_solution`, `rubric`, `grading`.
- **200 OK**: `{ "lesson_key", "subject_id", "subject_title", "code", "title", "summary", "sort_order", "lecture_md", "resources": [...], "questions": [{ "qid", "type", "points", "prompt_md", "options": [{"key","text"}], "answer_modes", "template_md", "background_asset", "background_asset_url" }], "progress": {...}, "active_attempt": {...}|null }`

### 5. `POST /api/attempts`
Tạo hoặc tiếp tục lượt đang `in_progress` của bài học (chạy trong `BEGIN IMMEDIATE`).
- Body: `{ "lesson_key": "CHEM201::L01", "mode": "practice" | "exam", "time_limit_sec": 1800 | null, "force_new": false }`
- **200 OK**: chi tiết lượt làm (giống `GET /api/attempts/{id}`) kèm `"resumed": true | false`.

### 6. `GET /api/attempts/{id}`
Trạng thái lượt làm, các câu trả lời đã lưu, đính kèm, trạng thái xuất tệp gần nhất.
- Khi `status="in_progress"`:
  - `mode="exam"`: ẩn hoàn toàn đáp án và giải thích.
  - `mode="practice"`: chỉ hiện `correct_key`, `is_correct`, `explanation_md` cho các câu MCQ đã `check`.
- Khi `status` là `awaiting_review`/`graded`: trả thêm kết quả MCQ và phần chấm tiêu chí cho các câu tự luận/lab đã chấm.

### 7. `PUT /api/attempts/{id}/answers/{qid}`
Tự lưu bài làm khi `status="in_progress"` (trả `409 CONFLICT` nếu đã nộp).
- Body: `{ "choice_key": "B" | null, "text_answer": "..." | null, "elapsed_sec": 120 | null }`
- **200 OK**: `{ "attempt_id", "qid", "choice_key", "text_answer", "grade_status", "elapsed_sec" }`

### 8. `POST /api/attempts/{id}/answers/{qid}/check`
Chấm ngay 1 câu MCQ khi `mode="practice"` và `status="in_progress"`. Từ chối (`400 INVALID_INPUT`) ở chế độ `exam` hoặc câu không phải `mcq`.
- Body (tùy chọn): `{ "choice_key": "B" }`
- **200 OK**: `{ "attempt_id", "qid", "choice_key", "is_correct", "score", "max_score", "correct_key", "explanation_md" }`

### 9. `POST /api/attempts/{id}/answers/{qid}/attachments`
Tải ảnh đính kèm (`multipart/form-data`, trường `file`) cho câu `constructed`/`lab` khi `in_progress`.
- Kiểm tra magic bytes PNG/JPEG/WebP, <= 8 MB, <= 6 ảnh/câu.
- **200 OK**: `{ "id", "filename", "mime", "rel_path", "url", "size_bytes", "created_at" }`

### 10. `DELETE /api/attachments/{id}`
Xóa tệp đính kèm khi lượt làm còn `in_progress`.
- **200 OK**: `{ "deleted": true, "id": 1 }`

### 11. `POST /api/attempts/{id}/submit`
Nộp bài: chấm toàn bộ MCQ ngay; câu `constructed`/`lab` chuyển `awaiting_review` và xuất gói Markdown tự chứa sang `submissions/<MaMon>/<TenBai>_<YYYYMMDD_HHMM>.<ext>` (cùng thư mục `<TenBai>_<ts>_attachments/`). Lượt chỉ có MCQ chốt `graded` ngay và bỏ qua xuất tệp (trừ khi `LMS_EXPORT_MCQ_ONLY=true`). Nộp lại cùng lượt ghi đè cùng `export_path`. Nếu ghi Drive thất bại, lượt nộp vẫn lưu trong DB và `export.status="failed"`.
- Body (tùy chọn): `{ "elapsed_sec": 300 }`
- **200 OK**: `{ "attempt_id", "attempt_no", "status", "mcq_score", "mcq_max_score", "total_score", "max_score", "awaiting": ["Q02"], "export": { "path", "status": "ok"|"failed"|"skipped", "error" }, "prompt_text", "mcq_results": [...] }`

### 12. `GET /api/attempts/{id}/package`
Lấy nội dung gói bài nộp + lời nhắc ngắn để sao chép/tải xuống trực tiếp (hoạt động cả khi xuất Drive thất bại).
- **200 OK**: `{ "rel_path", "filename", "prompt_text", "content", "attachments": [...] }`

### 13. `POST /api/attempts/{id}/export/retry`
Xuất lại tệp gói chấm ra `/app/drive_data` sau khi lần xuất trước thất bại.
- **200 OK**: `{ "attempt_id", "export": { "path", "status", "error" }, "prompt_text" }`

### 14. `POST /api/attempts/{id}/review`
Nhập kết quả chấm cho lượt đã nộp (`awaiting_review` hoặc ghi đè `graded`).
- Body JSON mode: `{ "mode": "json", "raw_text": "```json ... ```" }`
- Body Manual mode: `{ "mode": "manual", "raw_text": "Nhận xét chung", "manual": [{ "qid": "Q02", "score": 6.5, "feedback": "..." }] }`
- Chống gian lận: server ghi đè `criterion`/`max_score` từ DB, kẹp `[0, max]`, làm tròn bội số `0.25`, tự tính tổng điểm. Hỗ trợ nhập từng phần và idempotent. Ghi best-effort `reviews/<MaMon>/<stem>.review.json`.
- **200 OK**: `{ "attempt_id", "status", "accepted": [...], "rejected": [...], "awaiting": [...], "total_score", "max_score", "review_path" }`

### 15. `POST /api/sync/courses`
Quét `/app/drive_data/courses/` và nạp/cập nhật học liệu (upsert, không xóa tiến độ). Dùng chung khóa tuần tự hóa với Auto-Sync để tránh chạy chồng chéo.
- **200 OK**: `{ "subjects", "lessons", "questions", "resources", "changed", "errors": [...], "warnings": [...], "duration_ms" }`

### 16. `POST /api/sync/reviews`
Quét `/app/drive_data/reviews/<MaMon>/*.review.json` chưa nhập, nhập bằng cùng bộ validate của endpoint #14 và đổi tên thành `*.imported.json`. Dùng chung khóa tuần tự hóa với Auto-Sync.
- **200 OK**: `{ "scanned", "imported", "skipped", "errors": [...], "results": [...] }`

### 17. `GET /api/sync/status`
Trạng thái bộ tự động đồng bộ nền (Auto-Sync tương thích rclone FUSE) và phiên bản đồng bộ hiện tại để UI tự làm mới khi có dữ liệu mới.
- **200 OK**:
```json
{
  "enabled": true,
  "running": true,
  "interval_sec": 15,
  "debounce_sec": 3,
  "sync_version": 1,
  "last_sync_at": "2026-12-15T10:15:00Z",
  "last_trigger": "auto",
  "last_courses_result": { "subjects": 1, "lessons": 1, "questions": 2, "resources": 2, "changed": true, "errors_count": 0, "warnings_count": 0, "duration_ms": 18 },
  "last_reviews_result": null,
  "last_error": null
}
```

### 18. `GET /api/sync/logs?limit=100`
Nhật ký đồng bộ gần nhất (`limit` trong `[1, 500]`).
- **200 OK**: `{ "logs": [{ "id", "ts", "action", "target", "level", "detail" }] }`

### 19. `GET /api/lessons/{subject_id}/{code}/history`
Lịch sử các lượt làm và thống kê `v_lesson_progress` của bài học.
- **200 OK**: `{ "lesson_key", "title", "progress": {...}, "attempts": [...] }`

### 20. `GET /api/library?scope=&subject_id=&lesson_code=`
Thư viện tài nguyên 3 tầng (`global`, `subject`, `lesson`).
- **200 OK**: `{ "resources": [{ "id", "scope", "subject_id", "lesson_id", "lesson_code", "kind", "title", "rel_path", "url", "is_default" }] }`

### 21. `GET /api/files/{rel_path:path}`
Phục vụ tệp tĩnh an toàn dưới `courses/` và thư mục đính kèm của `submissions/`. Chặn `..`, đường dẫn tuyệt đối, symlink ra ngoài, `lesson.json`/`subject.json` và đuôi ngoài danh sách trắng (`md, txt, pdf, png, jpg, jpeg, gif, webp, svg`). Với `.svg` trả kèm `Content-Security-Policy: sandbox`.

---

## Mở rộng v2.1 — Thư viện quản lý được & Bảng viết A5

Mọi thao tác ghi/sửa/xóa mềm/khôi phục của API Thư viện đều chạy qua khóa tuần tự hóa dùng chung của `AutoSyncManager`, tự làm mới fingerprint `courses/` và tăng `sync_version`. Thư mục `courses/_trash/` bị loại khỏi importer, watcher và bị chặn ở `GET /api/files/{path}`.

### 22. `GET /api/library` (mở rộng v2.1)
- Query bổ sung: `q` (tìm không phân biệt dấu theo `display_title`/`title`/`rel_path`), `kind` (`markdown|pdf|image|other`), `lesson_key` (`SUBJECT::CODE`) + `with_parents=1` (trả đủ 3 tầng bài > môn > chung), `include_trashed=1`.
- **200 OK**: `{ "resources": [{ "id", "scope", "subject_id", "subject_title", "lesson_id", "lesson_code", "lesson_title", "kind", "title", "raw_title", "display_title", "rel_path", "url", "is_default", "origin", "size_bytes", "file_mtime", "trashed_at" }], "counts": { "global", "subject", "lesson" } }`

### 23. `POST /api/library/upload`
Tải 1 hoặc nhiều tệp (`multipart/form-data`: `file`, `scope`, `subject_id?`, `lesson_code?`, `title?`).
- Đuôi cho phép: `md, txt, pdf, png, jpg, jpeg, webp, gif` (cấm `svg`, `html`, tệp thực thi); kiểm tra magic bytes cho `pdf`/ảnh và UTF-8 cho `md/txt`; tối đa 25 MB/tệp, 200 MB/đợt; trùng tên thêm hậu tố `-2`, `-3`; ghi nguyên tử; `origin="upload"`.
- **200 OK**: `{ "items": [...], "count": N }`

### 24. `POST /api/library/notes`
Tạo tệp ghi chú `.md` mới (`origin="note"`), `content_md` <= 1 MB.
- Body: `{ "scope": "global|subject|lesson", "subject_id?", "lesson_code?", "title", "content_md" }`
- **200 OK**: đối tượng tài nguyên đã tạo.

### 25. `PATCH /api/library/{id}`
Đổi tên hiển thị (`display_title` trong DB, không đổi tên tệp trên đĩa) hoặc đặt/bỏ mặc định (`is_default`, chỉ hợp lệ ở tầng `lesson`, tối đa 1 mặc định mỗi bài).
- Body: `{ "display_title?": "...", "is_default?": true | false }`
- **200 OK**: đối tượng tài nguyên sau cập nhật.

### 26. `DELETE /api/library/{id}`
Xóa mềm: chuyển tệp sang `courses/_trash/<YYYYMMDD_HHMMSS>/<rel_path>`, lưu `trashed_at` và `trash_rel_path`.
- **200 OK**: `{ "deleted": true, "id", "trashed_at", "trash_rel_path" }`

### 27. `POST /api/library/{id}/restore`
Khôi phục tệp từ thùng rác về vị trí gốc (tự thêm hậu tố nếu trùng tên và trả `"renamed": true`).
- **200 OK**: `{ "restored": true, "renamed": false, "resource": {...} }`

### 28. `GET /api/attempts/{id}/answers/{qid}/board`
Lấy tài liệu `.pnote` v2 của câu `constructed`/`lab` (kể cả sau khi đã nộp).
- **200 OK**: `{ "exists": true|false, "rev", "images_rev", "pages", "items_count", "updated_at", "doc": {...}|null }`

### 29. `PUT /api/attempts/{id}/answers/{qid}/board`
Lưu tài liệu `.pnote` v2 (<= 5 MB, 1–20 trang, 9 loại `k` chuẩn) với khóa lạc quan khi lượt còn `in_progress`.
- Body: `{ "base_rev": 0, "doc": { "version": 2, "current": 0, "meta": {...}, "pages": [...] } }`
- **200 OK**: `{ "rev", "images_rev", "pages", "items_count", "updated_at" }`
- **409 CONFLICT** (khi `base_rev` lệch): `{ "error": { "code": "CONFLICT", "message": "..." }, "server": { "rev", "updated_at", "doc" } }`

### 30. `POST /api/attempts/{id}/answers/{qid}/board/images`
Thay thế nguyên tử bộ ảnh PNG bảng viết (`multipart/form-data`: `rev`, `page_count`, `page_1..page_N` PNG magic bytes, <= 8 MB/trang, <= 20 trang, `rev <= board.rev`). Xóa ảnh trang thừa cũ và đặt `boards.images_rev = rev`.
- **200 OK**: `{ "rev", "images_rev", "count", "attachments": [...] }`

### Mở rộng v2.1 trên endpoint hiện có
- `GET /api/attempts/{id}`: mỗi `answers[]` thêm `board: {rev, images_rev, pages, items_count, updated_at} | null`; mỗi `attachments[]` thêm `source` (`upload|board`) và `page_no`.
- `POST /api/attempts/{id}/submit`: ghi `<qid>_board.pnote` vào `*_attachments/`, gói Markdown liệt kê PNG bảng viết kèm `(bảng viết, trang n)`, và trả thêm `"warnings": ["board_images_stale:<qid>"]` nếu bảng viết có nét nhưng `images_rev < rev`.

---

## Mở rộng v3.1 — Mục lục JSON tùy biến cho PDF, Docs và Bài giảng (`docs/TOC_SCHEMA.md`)

Tệp `*.toc.json`, `toc.json`, `_toc.json` trong `courses/` được importer tự động ghép khớp vào tài liệu/bài giảng tương ứng và ẩn khỏi danh sách tài nguyên thường. Mọi thao tác ghi/xóa đều chạy qua khóa tuần tự hóa của `AutoSyncManager`.

### 31. `GET /api/library/{id}/toc`
Lấy mục lục JSON đã gắn với tài nguyên `#id`.
- **200 OK**: `{ "resource_id", "rel_path", "title", "kind", "has_toc": true|false, "toc_items_count": N, "toc_rel_path": "...|null", "toc": {...}|null }`

### 32. `PUT /api/library/{id}/toc`
Nạp hoặc cập nhật mục lục JSON (chuẩn `schema_version: "1.0"`, tối đa 1 MB) cho tài nguyên `#id`, ghi nguyên tử tệp sidecar (`<filename>.toc.json` hoặc `lecture.toc.json`) cùng thư mục tài liệu.
- Body: `{ "toc": {...} }` hoặc `{ "raw_json": "{...}" }`
- **200 OK**: giống `GET /api/library/{id}/toc` với `has_toc: true`.

### 33. `DELETE /api/library/{id}/toc`
Gỡ mục lục JSON của tài nguyên `#id` (xóa tệp sidecar `*.toc.json` nếu là tệp riêng, không xóa tệp gộp `toc.json`).
- **200 OK**: `{ "deleted": true, "resource_id", "removed_file": true|false }`

### 34. `GET /api/lessons/{subject_id}/{code}/lecture/toc`
Lấy mục lục JSON của bài giảng (`lecture.md`) thuộc bài học.
- **200 OK**: `{ "lesson_key", "title", "has_toc": true|false, "toc_items_count": N, "toc_rel_path": "...|null", "toc": {...}|null }`

### 35. `PUT /api/lessons/{subject_id}/{code}/lecture/toc`
Nạp/cập nhật mục lục JSON cho bài giảng (`lecture.toc.json` trong thư mục bài học).
- Body: `{ "toc": {...} }` hoặc `{ "raw_json": "{...}" }`
- **200 OK**: giống `GET .../lecture/toc`.

### 36. `DELETE /api/lessons/{subject_id}/{code}/lecture/toc`
Gỡ mục lục JSON của bài giảng và xóa `lecture.toc.json` nếu là tệp sidecar riêng.
- **200 OK**: `{ "deleted": true, "lesson_key", "removed_file": true|false }`

### Mở rộng v3.1 trên endpoint hiện có
- `GET /api/library` và `GET /api/subjects/{id}`: mỗi tài nguyên bổ sung `has_toc`, `toc_items_count`, `toc_rel_path`.
- `GET /api/lessons/{subject_id}/{code}`: bổ sung `lecture_toc`, `lecture_toc_rel_path`; mỗi phần tử trong `resources[]` bổ sung `has_toc`, `toc_items_count`.
- `POST /api/library/upload`: hỗ trợ tải kèm tệp `*.toc.json` / `toc.json` / `_toc.json` (<= 1 MB, hợp lệ theo chuẩn `1.0`), tự ghép khớp ngay vào tài liệu trong phạm vi và trả thêm `tocs_saved`, `tocs_linked`.
