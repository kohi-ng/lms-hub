# Kiến trúc `lms-hub` v2 (FastAPI + SQLite + `/app/drive_data`)

## 1. Sơ đồ luồng tổng thể

```text
Người dùng (Mobile / Desktop qua Tailnet)
   |
   | HTTPS https://vps-las-vegas.tailb2e7d8.ts.net/lms (Tailscale Serve cắt /lms)
   v
FastAPI + Uvicorn (127.0.0.1:8201 -> container :8000, appuser 1001:1002)
   |-- StripPrefixMiddleware("/lms") chịu được cả có & không có tiền tố /lms
   |-- Phục vụ tĩnh frontend/ (HTML/CSS/JS thuần, vendor offline: marked, DOMPurify, KaTeX)
   |
   +--> SSD cục bộ: ./data/lms.db -> /app/data/lms.db (SQLite WAL, BEGIN IMMEDIATE)
   |      Bảng chuẩn hóa: subjects, lessons, resources, questions, mcq_options,
   |      rubric_criteria, attempts, answers, answer_criteria, attachments,
   |      reviews, exports, sync_logs + Views: v_lesson_progress, v_subject_stats
   |      (Backup nóng hằng ngày lên ~/drive-vegas/backups/lms-hub qua lms-backup.timer)
   |
   +--> rclone FUSE mount: ~/drive-vegas/lms-data -> /app/drive_data (propagation: rslave)
          |-- courses/      : _library/, <MaMon>_<TenMon>/subject.json, <MaBai>_<TenBai>/lesson.json, lecture.md, materials/, assets/
          |-- submissions/  : <MaMon>/<TenBai>_<YYYYMMDD_HHMM>.md + <TenBai>_<ts>_attachments/Q02_p1.jpg
          +-- reviews/      : <MaMon>/<TenBai>_<YYYYMMDD_HHMM>.review.json (đổi thành .imported.json sau quét)

Luồng chấm tự luận / thực hành (lab) với Gemini Web:
  Nộp bài -> Backend chấm MCQ ngay, xuất gói Markdown tự chứa + ảnh rời (TC-17 Plan B)
          -> Người dùng mở Gemini Web -> `+` -> Google Drive chọn tệp .md (+ đính kèm ảnh) -> dán lời nhắc
          -> Dán JSON kết quả vào Web (hoặc nhập tay dự phòng)
          -> Backend validate rubric, chống gian lận điểm (clamp + làm tròn 0.25 + server cộng tổng)
          -> Lưu DB + ghi reviews/...review.json -> Views cập nhật tiến độ & điểm TB
```

## 2. Các quyết định thiết kế chính

1. **Tách dữ liệu nóng/bền vững**: SQLite WAL nằm hoàn toàn trên SSD (`/app/data/lms.db`) để tránh khóa tệp/hỏng DB trên FUSE. Học liệu, bài nộp Markdown, ảnh đính kèm và bản lưu review nằm trên `/app/drive_data` để an toàn khi GCP Spot VM bị thu hồi.
2. **Migration không mất dữ liệu từ khung v1**: DB hiện có bảng `subjects` (`id INTEGER PK, code UNIQUE`) và `assignments`. Trước khi áp dụng `001_init.sql`, bộ migration tự tạo bản sao nóng `lms.db.pre-migrate-<ts>`, đổi tên bảng cũ thành `legacy_subjects` và `legacy_assignments`, tạo lược đồ v2 và di cư 4 môn cũ sang `subjects` mới (`id = code`).
3. **Bổ sung `questions.content_hash`**: Thêm cột `content_hash` trên bảng `questions` để phát hiện chính xác câu hỏi bị sửa sau khi đã có bài làm (ghi `sync_logs` mức `warning`, không tự chấm lại).
4. **Ẩn đáp án tuyệt đối (Whitelist)**: Mọi phản hồi cho học sinh (`GET /api/lessons/{subject_id}/{code}` và `GET /api/attempts/{id}` lúc đang làm) chỉ đi qua Pydantic model danh sách trắng, không serialize trực tiếp hàng SQLite; không bao giờ rò rỉ `correct_key`, `is_correct`, `explanation_md`, `reference_solution`, `rubric`.
5. **Xuất bài nộp an toàn chống prompt-injection & lỗi mount**: Bài làm học sinh được bọc trong hàng rào code dài hơn mọi dãy backtick có trong bài. Nếu ghi vào `/app/drive_data` thất bại, lượt nộp vẫn lưu thành công trong SQLite, bảng `exports` ghi `status='failed'` và UI cung cấp nút `Thử xuất lại` cùng nút tải gói trực tiếp từ API.
6. **Subpath `/lms` hai lớp**: Đoạn `<script>` đồng bộ đầu `<head>` thiết lập `<base href>` kết thúc bằng `/` để xử lý trường hợp Tailscale Serve proxy `/lms` (không có `/`) thẳng về `/` mà không redirect; đồng thời backend gắn ASGI middleware cắt `/lms` nếu có.
7. **Render Markdown + KaTeX an toàn**: Pipeline cố định `extractMathTokens` -> `marked.parse` -> `DOMPurify.sanitize` -> khôi phục công thức đã HTML-escape -> `renderMathInElement`. Toàn bộ thư viện vendor lưu cục bộ, không gọi CDN, không dùng emoji.

## 3. Rủi ro đã xác nhận trên VPS và biện pháp giảm thiểu

| Rủi ro | Hiện trạng đo được | Biện pháp |
| :--- | :--- | :--- |
| FUSE chặn `dockerd` (`root`) | `stat ~/drive-vegas/lms-data: permission denied` do thiếu `user_allow_other` & `--allow-other` | Ghi lệnh đề xuất cho người dùng chạy tay với `sudo`; dev/E2E dùng `docker-compose.dev.yml` (`volumes: !override`) với `./drive_data_dev`. |
| `rclone` dùng `scope = drive.file` | Chỉ thấy tệp do chính rclone tạo; tệp tải tay/Gemini ghi trực tiếp trên Drive web không hiện | Luồng dán kết quả chấm trên web là luồng chính; cảnh báo rõ ở màn Đồng bộ (`POST /api/sync/reviews`). |
| Gemini Drive picker đọc `.md` | Chưa kiểm chứng thực tế trên Gemini Web | Hỗ trợ biến môi trường `LMS_EXPORT_EXT=txt` để đổi đuôi xuất sang `.txt` mà không sửa mã. |
| GCP Spot VM bị thu hồi | SSD cục bộ có thể mất khi recreate VM | `lms-backup.timer` sao lưu nóng DB 7 bản lên `~/drive-vegas/backups/lms-hub`; `courses/`, `submissions/`, `reviews/` đồng bộ sẵn trên Drive. |

## 4. Kiến trúc Workspace STEM (v3 / `ui3`)

### Soạn thảo STEM
- Khối soạn thảo trong màn làm bài (`frontend/js/editor/`) thay `<textarea>` trần bằng bộ soạn thảo Markdown + LaTeX + Hóa học (`mhchem@0.16.11` cục bộ trong `frontend/vendor/katex/mhchem.min.js`) không dùng framework/bundler.
- Lõi nhập liệu thuần (`textarea-kit.js`) xử lý bọc ký tự, thụt/giảm lề, dán tự động, lịch sử undo/redo riêng và điều phối phím `Tab` theo thứ tự ưu tiên: `(1) phiên tab-stop của snippets` -> `(2) nhảy ô bảng Markdown` -> `(3) thụt lề 2 dấu cách` (nhấn `Esc` trả `Tab` về trình duyệt).
- Xem trước trực tiếp (`preview.js`) chạy qua `md.js` (`marked` -> `DOMPurify` + `stripUnsafeImages` chỉ cho phép ảnh `api/files/` hoặc `data:image/...;base64,` -> khôi phục KaTeX/`mhchem` có HTML-escape), debounce 180ms với 3 chế độ `Soạn | Tách đôi | Xem trước` và giữ nguyên cấu trúc thẻ khi cuộn.
- Máy tính nội tuyến (`calc.js` bộ phân tích đệ quy không dùng `eval`/`Function` + `calc-trigger.js`) hỗ trợ gõ biểu thức kết thúc bằng `/=` hoặc `==`, hằng số vật lý/hóa học (`R`, `F`, `N_A`, `h`, `c`, `k_B`, `g`, `pi`, `e`, ...) và làm tròn chữ số có nghĩa.
- Menu công thức 3 cột (`formula-catalog.js`, `formula-menu.js`, `snippets.js`) phân nhóm Toán/Lý/Hóa/Chung, hỗ trợ tìm kiếm không dấu, phím tắt `Alt+M`, chèn bảng thường hoặc bảng ICE (`table-kit.js`), và dán ảnh trực tiếp từ clipboard (`paste-image.js`) rồi tải lên endpoint đính kèm hiện có.

### Tài liệu: mục lục suy từ heading
- Bộ đọc tài liệu (`frontend/js/components/docviewer.js`) và khung tài liệu (`refpane.js`) dùng chung một tầng xử lý `stripFrontMatter()` trước khi vừa dựng mục lục vừa render Markdown, tránh lệch vị trí heading khi tệp có YAML front-matter.
- Mục lục (`doc-toc.js`) suy trực tiếp từ các thẻ heading (`h1`–`h4`) đã render, tạo `id` slug nhất quán không dấu và dùng `IntersectionObserver` để làm nổi bật mục đang đọc, hỗ trợ nhảy mượt đến từng mục mà không cần metadata riêng trong DB hay backend.
- Tìm kiếm trong tài liệu (`doc-search.js`) chuẩn hóa bỏ dấu tiếng Việt (NFD), đánh dấu khớp trên các text node an toàn (bỏ qua khối `.katex`, `code`, `pre`, `script`, `style`) và cho phép nhảy vòng `Enter` / `Shift+Enter` (`Ctrl+F` khi tiêu điểm ở cột tài liệu).
- `refpane.js` hỗ trợ mở nhiều tài liệu dạng tab động có nút đóng (lưu vị trí cuộn từng tab theo khóa bài học + tệp), phím tắt `Ctrl+\` bật/tắt khung tài liệu trên cùng (kể cả khi lớp phủ Bảng viết đang mở), kết hợp chế độ Zen (`zen.js`) và hộp công cụ Bảng viết cố định 2 chế độ (`Trên`/`Phải`) trên màn hình `>= 700px` (`wb/dock.js`).

### Mục lục JSON tùy biến cho PDF, Docs và Bài giảng (`v3.1`)
- Tệp mục lục chuẩn `schema_version: "1.0"` (`docs/TOC_SCHEMA.md`) lưu cùng thư mục với tài liệu trong `courses/` theo dạng sidecar (`<filename>.toc.json`, `<stem>.toc.json`, `lecture.toc.json`) hoặc manifest gộp thư mục (`toc.json`, `_toc.json`).
- `backend/toc.py` xác thực cấu trúc cây (tối đa 5 cấp, 500 mục, `page_offset` cho PDF, `anchor`/`heading`/`match`/`line` cho Markdown/TXT/Bài giảng) và ghép khớp tự động trong `import_courses()` (tương thích hoàn toàn với Auto-Sync `watcher.py`). Bản chuẩn hóa được lưu cache trong SQLite (`003_document_tocs.sql`: `resources.toc_json`, `lessons.lecture_toc_json`) để mở tức thì mà không phải đọc lại FUSE.
- Ở frontend, `docviewer.js` cung cấp cả `mountDocViewer` (Markdown, `.txt` đánh số dòng, Bài giảng — hỗ trợ nhảy theo heading, khớp đoạn chữ `match`, hoặc số dòng `line`) và `mountPdfViewer` (nhảy trang PDF chính xác qua `buildPdfPageUrl` kết hợp tạo mới `<iframe>` cùng ô nhập trang nhanh), đi kèm hộp thoại `toc-modal.js` cho phép chọn tệp `.toc.json`, dán/chỉnh sửa trực tiếp hoặc tải mẫu chuẩn.
