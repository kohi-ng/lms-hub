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
