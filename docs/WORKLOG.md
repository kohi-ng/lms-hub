# WORKLOG — Nâng cấp `lms-hub` (v2)

Nhánh phát triển: `feat/lms-v2` (tách từ commit gốc `854b9a4` trên `main`).

---

## Phase 0: Khảo sát hệ thống và lưu hồ sơ (2026-12-15)

### 1. Hiện trạng mã nguồn, endpoint, DB và container
- **Tệp khung gốc (17 tệp tracked)**: `.dockerignore`, `.env.example`, `.github/workflows/build-ghcr.yml`, `.gitignore`, `Dockerfile`, `README.md`, `backend/__init__.py`, `backend/config.py`, `backend/db.py`, `backend/main.py`, `backend/requirements.txt`, `data/.gitkeep`, `data/uploads/.gitkeep`, `docker-compose.yml`, `frontend/index.html`, `scripts/backup-data.sh`, `scripts/deploy.sh`.
- **Endpoint hiện có (cần giữ tương thích)**:
  - `GET /api/health` -> `{status, service, timestamp_utc, app_version, image_version, git_sha, database, disk}`
  - `GET /api/subjects` -> `{count, subjects: [...]}`
  - `GET /api/subjects/{code}` -> chi tiết môn
  - `GET /`, `GET /index.html` -> `frontend/index.html`
- **SQLite hiện có (`data/lms.db`, WAL mode, 32 KB)**:
  - `schema_meta`: 2 dòng (`schema_version=1`, `seeded_sample_data=1`)
  - `subjects`: 4 dòng (`KTCT`, `CSDL`, `TAHT`, `PLDC`), `id INTEGER PRIMARY KEY AUTOINCREMENT`, `code TEXT NOT NULL UNIQUE` -> **xung đột tên bảng & kiểu khóa chính với bảng `subjects` mới (`id TEXT PRIMARY KEY`)**, cần đổi tên thành `legacy_subjects` và di cư sang `subjects` mới trong migration Phase 1.
  - `assignments`: 8 dòng (tham chiếu `subjects(id)`) -> đổi tên thành `legacy_assignments` để bảo toàn dữ liệu cũ.
- **Bản sao lưu DB trước thử nghiệm**: `/tmp/lms-backup-20261215_090522.db` (tạo bằng `sqlite3 .backup` qua container `lms-hub`, 32 KB).
- **Container đang chạy**: `lms-hub` (`ghcr.io/local/lms-hub:latest`, `127.0.0.1:8201->8000/tcp`, healthy).
- **UID/GID**:
  - Host `charliekhoinguyen`: `uid=1001, gid=1002`
  - Container `appuser`: `uid=1001(appuser), gid=1002(appgroup)` (khớp sẵn trong `Dockerfile`).
- **Công cụ**: Docker Server `29.10.2`, Docker Compose `v5.8.1` (hỗ trợ `!override`), Python `3.12.3` + `python3-venv`, `gh` CLI đã đăng nhập (`kohi-ng`).

### 2. Kiểm chứng giả định hạ tầng (chỉ đọc)
1. **rclone mount (`~/drive-vegas`)**:
   - `mount`: `gdrive-vegas: on /home/charliekhoinguyen/drive-vegas type fuse.rclone (rw,nosuid,nodev,relatime,user_id=1001,group_id=1002)`, propagation `shared`.
   - Unit `~/.config/systemd/user/rclone-drive-vegas.service`: đang chạy `--vfs-cache-mode writes`, `--umask 022`, **chưa có `--allow-other`**.
   - `/etc/fuse.conf`: dòng `#user_allow_other` đang bị comment.
   - `~/.config/rclone/rclone.conf`: `type = drive`, `scope = drive.file`, `root_folder_id = 173Q4CCzxkHE5qCWnutOxBEkuFZmunFpM`.
   - `~/drive-vegas/lms-data` đã tồn tại và có sẵn `courses/`, `reviews/`, `submissions/` (`drwxr-xr-x`, sở hữu `1001:1002`).
2. **Thử quyền ghi từ container vào `~/drive-vegas/lms-data`**:
   - Lệnh thử: `docker run --rm --mount type=bind,source=/home/charliekhoinguyen/drive-vegas/lms-data,target=/app/drive_data,bind-propagation=rslave ghcr.io/local/lms-hub:latest ...`
   - Kết quả: **THẤT BẠI** — `docker: Error response from daemon: invalid mount config for type "bind": stat /home/charliekhoinguyen/drive-vegas/lms-data: permission denied`.
   - Nguyên nhân: `dockerd` chạy bằng `root` (UID 0), Linux FUSE chặn mọi UID khác chủ mount (kể cả `root`) khi thiếu `--allow-other` (và `user_allow_other` trong `/etc/fuse.conf`).
3. **Tailscale Serve subpath `/lms`**:
   - `tailscale serve status`: `https://vps-las-vegas.tailb2e7d8.ts.net (tailnet only)` -> `/lms proxy http://127.0.0.1:8201`.
   - `GET http://127.0.0.1:8201/api/health`: `200 OK`
   - `GET https://vps-las-vegas.tailb2e7d8.ts.net/lms/api/health`: `200 OK` -> Tailscale Serve **cắt tiền tố `/lms`** trước khi chuyển tiếp.
   - `GET http://127.0.0.1:8201/lms/api/health`: `404 Not Found` (trước khi có middleware cắt `/lms`).
   - `GET https://vps-las-vegas.tailb2e7d8.ts.net/lms`: `200 OK` trả thẳng HTML (**không redirect** sang `/lms/`).
   - `GET https://vps-las-vegas.tailb2e7d8.ts.net/lms/`: `200 OK`.
   - **Quyết định đường dẫn Phase 5**: Chèn `<script>` đồng bộ đầu `<head>` của `frontend/index.html` tạo `<base href>` kết thúc bằng `/`, dùng toàn bộ đường dẫn tương đối (`css/...`, `js/...`, `vendor/...`, `api/...`), kết hợp ASGI middleware `StripPrefixMiddleware("/lms")` ở backend.

### 3. Vướng mắc & Lệnh đề xuất (cần người dùng chạy tay, không tự sửa)
1. **Bật `user_allow_other` và `--allow-other` cho rclone** (để `dockerd` mount được `~/drive-vegas/lms-data` vào container production):
   ```bash
   sudo sed -i 's/^#user_allow_other/user_allow_other/' /etc/fuse.conf
   grep '^user_allow_other' /etc/fuse.conf
   ```
   Sau đó thêm `--allow-other --uid 1001 --gid 1002` vào `ExecStart=` trong `~/.config/systemd/user/rclone-drive-vegas.service`, rồi chạy:
   ```bash
   systemctl --user daemon-reload
   systemctl --user restart rclone-drive-vegas.service
   mount | grep drive-vegas
   ```
2. **`scope = drive.file` của rclone**: rclone chỉ thấy tệp do chính nó tạo. Tệp tạo trực tiếp trên Google Drive web hoặc do Gemini ghi ra Drive sẽ không xuất hiện trong `~/drive-vegas/lms-data/reviews/`. Luồng dán kết quả chấm trên web là luồng chính. Nếu cần tự thả học liệu/review trực tiếp trên Drive web, người dùng cần tự cấu hình lại `rclone` sang `scope = drive`.

### 4. Hồ sơ đã lưu
- `docs/01-phan-tich-anh-xa.md` (bản sao tài liệu ánh xạ GAS -> SQLite)
- `docs/02-prompt-agy.md` (bản sao đặc tả triển khai)
- `docs/ARCHITECTURE.md` (kiến trúc hệ thống v2)

---

## Phase 1: Hạ tầng, cấu hình, lược đồ SQLite và migration (2026-12-15)

- **Compose & Docker**:
  - `docker-compose.yml`: bổ sung bind mount `/home/charliekhoinguyen/drive-vegas/lms-data` -> `/app/drive_data` (`propagation: rslave`, ghi đè qua `LMS_HOST_DRIVE_DIR`) và các biến `LMS_DB_PATH`, `LMS_DRIVE_DIR`, `LMS_EXPORT_EXT`, `LMS_EXPORT_MCQ_ONLY`, `LMS_TZ_OFFSET_HOURS`.
  - `docker-compose.dev.yml`: override dùng `volumes: !override` với `./data-dev` và `./drive_data_dev`, `container_name: lms-hub-dev`, không bị `scripts/deploy.sh` sử dụng.
  - `backend/requirements.txt`: bổ sung `python-multipart` cho FastAPI `UploadFile`. Tạo `requirements-dev.txt` (`pytest`, `httpx`) ngoài image.
  - `.gitignore`, `.dockerignore`: bổ sung `data-dev/`, `drive_data_dev/`, `data/*.pre-migrate-*`, giữ ngoại lệ `!scripts/import_courses.py` trong `.dockerignore`.
- **Cấu hình & DB**:
  - `backend/config.py`: `get_settings()` đọc động từ biến môi trường (an toàn khi test đổi env), múi giờ mặc định UTC+7.
  - `backend/migrations/001_init.sql`: đủ 14 bảng (13 bảng nghiệp vụ + `schema_migrations`), 8 index, 2 view `v_lesson_progress` và `v_subject_stats`. Tinh chỉnh nhỏ so với đặc tả: bổ sung cột `questions.content_hash TEXT` để phát hiện đề câu hỏi đổi sau khi có bài làm.
  - `backend/db.py`: WAL, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`, `begin_immediate` có retry chống `SQLITE_BUSY`, tự sao lưu nóng `.pre-migrate-<ts>` trước khi migrate DB có sẵn dữ liệu.
- **Xử lý bảng cũ xung đột (`data/lms.db`)**:
  - Đổi tên `subjects` -> `legacy_subjects` và `assignments` -> `legacy_assignments`, tạo lược đồ v2 và di cư 4 môn (`KTCT`, `CSDL`, `TAHT`, `PLDC`) sang `subjects` mới (`id = code`), ghi log `migrate_v1_to_v2`.
- **Kiểm chứng**:
  - `docker compose config --quiet` -> OK; `docker compose -f docker-compose.yml -f docker-compose.dev.yml config` -> xác nhận `!override` hoạt động đúng.
  - Thử `init_db()` trên DB trống (2 lần) -> tạo đủ 14 bảng + 2 view, lần 2 no-op.
  - Thử `init_db()` trên bản sao `/tmp/lms-backup-20261215_090522.db` -> tạo `.pre-migrate-*`, di cư 4 môn, giữ nguyên 8 dòng `legacy_assignments`, `PRAGMA foreign_key_check` sạch.

---

## Phase 2: Importer học liệu, kiểm tra, CLI và dữ liệu mẫu (2026-12-15)

- **Đã tạo/cập nhật**:
  - `backend/importer.py`: port đầy đủ quy tắc kiểm tra `Validator.gs` (`schema_version` 1.0/1.1/1.2, tự nâng cấp v1.0, hỗ trợ `type: "lab"` + `template_md`, kiểm khớp tiền tố thư mục, rubric sum, `qid` trùng, phân mức `error`/`warning`), upsert bảo toàn tiến độ, `content_hash` bài và câu hỏi, quét thư viện 3 tầng (`global`/`subject`/`lesson`), `active=0` khi bài/môn/câu biến mất khỏi đĩa.
  - `scripts/import_courses.py`: CLI gọi trực tiếp `backend.importer.import_courses` (`--drive-dir`, `--db-path`, `--dry-run`), đã bổ sung `COPY scripts/import_courses.py` vào `Dockerfile`.
  - `docs/sample_courses/CHEM201_HoaPhanTich/`: `subject.json`, `L01_CanBangAxitBazo/lesson.json` (1 MCQ + 1 constructed theo `MASTER_SPEC.md` 5.2), `lecture.md` (KaTeX), `materials/bang_hang_so.md`.
- **Kiểm chứng**:
  - CLI `--dry-run` và áp dụng thật trên dữ liệu mẫu: `1 môn, 1 bài, 2 câu, 2 tài nguyên, 0 lỗi, 0 cảnh báo`.
  - Thử 5 bài cố tình lỗi (rubric lệch, `qid` trùng, `correct_key` sai, sai tiền tố thư mục, JSON hỏng): chỉ bỏ riêng 5 bài lỗi, ghi 5 dòng `sync_logs`, bài `L01` và tiến độ `completed (best_score=8.5)` vẫn nguyên vẹn.

---

## Phase 3: API, chấm điểm, xuất Markdown, tệp đính kèm và `docs/API.md` (2026-12-15)

- **Các module đã tạo/cập nhật**:
  - `backend/errors.py`: chuẩn hóa phản hồi lỗi `{"error": {"code", "message"}}` (`NOT_FOUND`, `INVALID_INPUT`, `IMPORT_INVALID`, `CONFLICT`, `INTERNAL`).
  - `backend/grading.py`: hàm thuần không đụng DB (`round_quarter` half-up khớp JS, `grade_mcq`, `compute_lesson_progress`, `compute_subject_stats`, `extract_json`, `validate_and_normalize_review`).
  - `backend/export.py`: `sanitize_slug` bỏ dấu tiếng Việt, `make_safe_fence` chống prompt-injection vượt mọi dãy backtick, xuất gói Markdown tự chứa không MCQ/không emoji, ghi nguyên tử có fallback FUSE, ghi `reviews/<MaMon>/<stem>.review.json`.
  - `backend/files.py`: kiểm tra magic bytes PNG/JPEG/WebP, giới hạn 8 MB và 6 ảnh/câu; `resolve_safe_file` chặn `..`, đường dẫn tuyệt đối, symlink ra ngoài gốc cho phép, danh sách trắng đuôi tệp, kèm `Content-Security-Policy: sandbox` cho SVG.
  - `backend/schemas.py`: response model danh sách trắng tuyệt đối cho học sinh (`StudentLessonResponse`, `StudentQuestion`, `StudentOption`).
  - `backend/service.py`: vòng đời lượt làm (`BEGIN IMMEDIATE`), tự lưu, `check` MCQ tức thì ở `practice`, đính kèm ảnh & di chuyển sang `*_attachments/` khi nộp, nộp bài chịu lỗi mount (`exports.failed` + `retry`), nhập chấm JSON/manual idempotent, quét `reviews/` đổi tên `.imported.json`.
  - `backend/main.py`: ASGI `StripPrefixMiddleware("/lms")`, đủ 20 endpoint REST + `/api/docs` + phục vụ tĩnh `frontend/`.
  - `docs/API.md`: đóng băng hợp đồng API cho toàn bộ 20 endpoint.
- **Kiểm chứng**: smoke-test `.venv` xác nhận đủ 20 đường dẫn trong `/api/openapi.json`, `/api/health`, `/lms/api/health`, `/api/docs` đều trả `200 OK`.

---

## Phase 4: Bộ test `pytest` 10 nhóm (2026-12-15)

- **Đã tạo**: `pytest.ini`, `tests/conftest.py`, `tests/test_migrations.py`, `tests/test_importer.py`, `tests/test_anti_leak.py`, `tests/test_attempts.py`, `tests/test_export.py`, `tests/test_review_and_scoring.py`, `tests/test_attachments_and_files.py`, `tests/test_prefix_and_health.py`.
- **Môi trường**: `.venv` trên host (không nằm trong Docker image), dùng `tmp_path` độc lập cho từng test.
- **Kết quả chạy thật (`.venv/bin/pytest -q`)**:
  - `38 passed, 1 warning in 2.44s` (0 failed, 0 skipped).

---

## Phase 5: Giao diện mobile-first thuần HTML/CSS/JS (2026-12-15)

- **Thư viện vendor cục bộ (`frontend/vendor/`, tổng 672 KB)**:
  - `marked@15.0.6` (`marked.min.js`), `DOMPurify@3.2.4` (`purify.min.js`), `KaTeX@0.16.11` (`katex.min.js`, `katex.min.css` chỉ giữ 20 font `.woff2`, `auto-render.min.js`), ghi phiên bản/nguồn/SHA-256 trong `frontend/vendor/README.md`.
- **Kiến trúc frontend**:
  - `frontend/index.html`: chèn `<base href>` đồng bộ đầu `<head>` cho subpath `/lms` và `/lms/`, chỉ dùng đường dẫn tương đối, không CDN.
  - `frontend/css/tokens.css`, `frontend/css/base.css`: Dark (`#202126`, `#25262c`, `#477de8`, `#3fb27f`, `#e0a43a`, `#e5534b`) và Light dịu mắt; mobile-first 1 cột, `100dvh`, vùng chạm >= 44px, input >= 16px, thanh hành động cố định đáy tôn trọng `safe-area-inset-bottom`, chế độ 2 cột kéo thả thanh chia ở `>= 1000px`.
  - `frontend/js/{app,api,router,state,md,icons}.js`: hash router, pipeline Markdown -> DOMPurify -> khôi phục KaTeX có HTML-escape chống XSS, lưu nháp `localStorage` trong `try/catch` + `beforeunload`, icon SVG inline (0 emoji).
  - Đủ 8 màn hình trong `frontend/js/views/`: `home.js`, `subject.js`, `lesson.js`, `attempt.js`, `review.js`, `result.js`, `sync.js`, `settings.js`.
- **Kiểm chứng**:
  - Kiểm tra tự động 18 tệp UI + `backend/export.py`: 0 emoji, 0 URL CDN, 0 đường dẫn tuyệt đối trong `index.html`, toàn bộ đồ thị ES module import hợp lệ.
  - Thử phục vụ 28 đường dẫn tĩnh/vendor qua FastAPI với cả `/` và `/lms/`: tất cả `200 OK`.

---

## Phase 6: Kiểm chứng đầu-cuối (E2E), tài nguyên và khôi phục sạch (2026-12-15)

1. **`pytest -q` lần cuối**:
   - `38 passed, 1 warning in 2.51s` (0 failed, 0 skipped).
2. **E2E trên container `lms-hub-dev` (`http://127.0.0.1:8201` + Tailscale `/lms`)**:
   - `GET /api/health` & `GET /lms/api/health`: `200 OK`, `db_ok=true`, `drive_writable=true` — **PASS**.
   - Tailscale Serve (`https://vps-las-vegas.tailb2e7d8.ts.net`): `/lms`, `/lms/`, `/lms/api/health`, `/lms/css/tokens.css`, `/lms/css/base.css`, `/lms/js/app.js`, `/lms/vendor/katex/katex.min.css` đều `200 OK` — **PASS**.
   - `POST /api/sync/courses`: nạp `CHEM201_HoaPhanTich` (1 môn, 1 bài, 2 câu, 0 lỗi) — **PASS**.
   - CLI trong container (`docker exec lms-hub-dev python scripts/import_courses.py --dry-run`): `1 môn, 1 bài, 2 câu, 2 tài nguyên, 0 lỗi, 0 cảnh báo, 2 ms` — **PASS**.
   - `GET /api/subjects` & `GET /api/lessons/CHEM201/L01`: 0 khóa nhạy cảm bị rò rỉ — **PASS**.
   - `POST /api/attempts` (`practice`) -> `POST .../answers/Q01/check` (`choice_key="B"`, `score=2.0`) — **PASS**.
   - `PUT .../answers/Q02` + `POST .../answers/Q02/attachments` (`Q02_p1.png`) — **PASS**.
   - `POST .../submit`: xuất đúng `submissions/CHEM201/L01_Can_bang_axit_-_bazo_va_tinh_pH_dung_dich_20261215_1622.md` (không chứa MCQ/`correct_key`) và di chuyển ảnh sang `*_attachments/Q02_p1.png` — **PASS**.
   - `POST .../review` (JSON chấm cho Q02): chốt `graded` `9.5/10`, ghi `reviews/CHEM201/...review.json`, cập nhật `v_lesson_progress` (`completed`, `best_score=9.5`) và `v_subject_stats` (`completed_lessons=1`, `avg_score_pct=95.0`) — **PASS**.
3. **Thử quyền ghi thật vào `~/drive-vegas/lms-data` trong container `lms-hub:dev`**:
   - **LỖI (đúng dự đoán)**: `docker: Error response from daemon: invalid mount config for type "bind": stat /home/charliekhoinguyen/drive-vegas/lms-data: permission denied` (do `/etc/fuse.conf` chưa bỏ `#user_allow_other` và `rclone-drive-vegas.service` chưa có `--allow-other`). Không ghi gì vào Drive thật.
4. **Thử migration trên bản sao `data/lms.db` thật trong container `lms-hub:dev`**:
   - Trước: `subjects=4`, `assignments=8`, `schema_meta=2`.
   - Sau: tạo backup `lms.db.pre-migrate-20261215_092309`, `subjects` v2 gồm `['KTCT', 'CSDL', 'TAHT', 'PLDC']`, giữ nguyên `legacy_subjects=4` và `legacy_assignments=8`, `PRAGMA foreign_key_check=[]` — **PASS**.
5. **Tài nguyên đo thật**:
   - `docker stats --no-stream lms-hub-dev`: CPU `0.17%`, RAM `39.14MiB / 768MiB (5.10%)`.
   - Kích thước image `lms-hub:dev`: `277MB`.
   - Kích thước `frontend/vendor/`: `676K`.
6. **Khôi phục & dọn dẹp**:
   - Đã dừng/xóa `lms-hub-dev`, xóa image `lms-hub:dev`, dọn sạch `data-dev/`, `drive_data_dev/`, `/tmp/lms-migrate-verify`, `/tmp/lms-backup-*.db`.
   - Đã khởi động lại container production `lms-hub` (`ghcr.io/local/lms-hub:latest`), `GET http://127.0.0.1:8201/api/health` trả `200 OK` với dữ liệu gốc `subjects_count: 4, assignments_count: 8` nguyên vẹn.
   - Đã xác nhận `.github/workflows/build-ghcr.yml`, `scripts/deploy.sh`, `scripts/backup-data.sh` không bị thay đổi.

---

## Tính năng Auto-Sync tương thích `rclone` FUSE (`feat/auto-sync`, 2026-12-15)

- **Nhánh**: `feat/auto-sync` tách từ `main` (`3d81df5`).
- **Tệp tạo mới / cập nhật**:
  - `backend/watcher.py`: bộ theo dõi nền bằng `asyncio` + `os.scandir` tính chữ ký `(rel_path, size, mtime_ns)` (không dùng `inotify`, bỏ qua tệp ẩn/`.`/`.tmp`/`*.imported.json`), debounce/settle chống rung (`LMS_AUTO_SYNC_DEBOUNCE_SEC`, mặc định `3s`), khóa tuần tự hóa chung (`asyncio.Lock` + `threading.Lock`) cho cả Auto-Sync và manual Sync, chịu lỗi mount `OSError` không crash worker.
  - `backend/config.py`, `docker-compose.yml`, `Dockerfile`: thêm `LMS_AUTO_SYNC_ENABLED=true`, `LMS_AUTO_SYNC_INTERVAL_SEC=15`, `LMS_AUTO_SYNC_DEBOUNCE_SEC=3`.
  - `backend/importer.py`: theo dõi chính xác cờ `changed: bool` (chỉ trả `True` khi có thay đổi thực tế môn/bài/câu/tài nguyên hoặc vô hiệu hóa bản ghi bị xóa) để chỉ tăng `sync_version` khi có thay đổi thật.
  - `backend/main.py`, `docs/API.md`: khởi động/tắt `AutoSyncManager` trong `lifespan`, định tuyến `POST /api/sync/courses` và `POST /api/sync/reviews` qua khóa dùng chung, bổ sung `GET /api/sync/status` (hỗ trợ cả `/lms/api/sync/status`).
  - `frontend/js/api.js`, `frontend/js/app.js`, `frontend/js/views/sync.js`, `frontend/js/views/settings.js`: poll `GET api/sync/status` mỗi 15 giây chỉ khi `document.visibilityState === "visible"`, hiện toast (0 emoji) và tự tải lại khi đang ở Trang chủ/Môn học/Bài học/Chờ chấm (khi ô dán trống)/Đồng bộ; tuyệt đối không tự reload trên màn `attempt`; hiển thị thẻ trạng thái Auto-Sync ở Đồng bộ & Cài đặt.
  - `tests/conftest.py`, `tests/test_auto_sync.py`: thêm 6 test phủ đủ 5 kịch bản yêu cầu + mặc định env.
- **Kết quả kiểm chứng**:
  - `.venv/bin/pytest -q`: `44 passed, 1 warning in 5.48s` (gồm đủ 38 test v2 + 6 test Auto-Sync mới, 0 failed, 0 skipped).
  - Kiểm tra vệ sinh (19 tệp UI + `backend/watcher.py` + `backend/export.py`): 0 emoji, 0 URL CDN, toàn bộ ES module import hợp lệ.
  - Thử nghiệm thực tế trên `docker-compose.dev.yml` (`LMS_AUTO_SYNC_INTERVAL_SEC=2`, `LMS_AUTO_SYNC_DEBOUNCE_SEC=1`): thả `CHEM201_HoaPhanTich` vào `drive_data_dev/courses/` không gọi tay -> tự nạp sau vài giây (`sync_version=1`, `last_trigger="auto"`, `duration_ms=10`), `/api/subjects` trả về `CHEM201`, `/lms/api/sync/status` khớp.
  - Tài nguyên (`docker stats --no-stream lms-hub-dev`): RAM `38.85MiB / 768MiB (5.06%)`.
  - Đã dọn `lms-hub-dev`, xóa image `lms-hub:dev`, xóa `data-dev/` và `drive_data_dev/`, khởi động lại container production `lms-hub` (`GET /api/health` trả `200 OK`, `db_ok=true`, `drive_writable=true`).

---

## Vòng 2 (ui2): Thư viện quản lý được, Bảng viết A5, Thanh câu hỏi băng chuyền (2026-12-15)

### Phase 0: Chuẩn bị
- **Nhánh**: `feat/ui-board-library` tách từ `main` (`d896226`, đã gộp `feat/auto-sync`).
- **Mốc `pytest -q` trước khi sửa**: `44 passed, 1 warning in 5.22s`.
- **Công cụ kiểm chứng trên host**:
  - `Node v22.24.0`: có sẵn -> dùng `node --test tests/js/` cho các module JS thuần (`model.js`, `store.js` conflict logic, `carousel.js`, `refpane.js`).
  - Trình duyệt headless: `/usr/bin/google-chrome` (`159.0.8154.58`) đã có sẵn trên host -> ở Phase 5 cài `playwright` + `Pillow` vào venv tạm `/tmp/pw-venv` và chạy trực tiếp `executable_path="/usr/bin/google-chrome"` (không tải Chromium mới, dọn sạch sau Phase 5).
- **Hạ tầng rclone**: đã hoàn tất trên host (`--allow-other`, `scope = drive`, `--poll-interval 15s`, `drive_writable: true`).
- **Tài liệu đã lưu**: `docs/03-prompt-agy-tinh-chinh.md` (bản sao đặc tả), `docs/UI2_PLAN.md` (kế hoạch kiến trúc & sở hữu tệp). Đã clone chỉ-đọc `kohi-ng/lms-workspace-gas` vào `/tmp/gas-ref` để tham khảo `.pnote` / Writeboard (dọn sạch ở Phase 5).

### Phase 1: Backend (Migration 002, API Thư viện, API Bảng viết, phối hợp Auto-Sync)
- **Đã tạo/cập nhật**:
  - `backend/migrations/002_library_boards.sql`: mở rộng `resources` (`display_title`, `origin`, `size_bytes`, `file_mtime`, `trashed_at`, `trash_rel_path`), mở rộng `attachments` (`source`, `page_no`), tạo bảng `boards` + 2 index.
  - `backend/library.py`: quản lý thư viện 3 tầng (`GET /api/library` mở rộng `q`/`kind`/`lesson_key`/`with_parents`/`include_trashed`/`counts`, `POST /api/library/upload`, `POST /api/library/notes`, `PATCH /api/library/{id}`, `DELETE /api/library/{id}` xóa mềm vào `courses/_trash/`, `POST /api/library/{id}/restore`).
  - `backend/boards.py`: xác thực `.pnote` v2 (9 loại `k`, 1–20 trang, <= 5 MB), `GET/PUT .../board` với khóa lạc quan `base_rev` (`409 CONFLICT` trả kèm `server`), `POST .../board/images` thay thế nguyên tử PNG trang bảng viết.
  - `backend/files.py`, `backend/importer.py`, `backend/watcher.py`, `backend/service.py`, `backend/export.py`, `backend/errors.py`, `backend/schemas.py`, `backend/main.py`, `docs/API.md` (mục v2.1): chặn `_trash/` ở `/api/files/`, importer và watcher bỏ qua `courses/_trash/`, mọi thao tác ghi/sửa/xóa/khôi phục Thư viện đi qua khóa dùng chung `AutoSyncManager.run_library_mutation`, nộp bài ghi `<qid>_board.pnote` và liệt kê PNG bảng viết kèm `(bảng viết, trang n)` + cảnh báo `board_images_stale`.
- **Kiểm chứng (`pytest -q`)**: `50 passed, 1 warning in 10.18s` (44 test cũ + `test_migration_002.py`, `test_library_manage.py`, `test_boards.py`).

### Phase 2: Màn hình làm bài (Thanh câu hỏi băng chuyền, Khung tài liệu RefPane, 3 tab trả lời)
- **Đã tạo/cập nhật**:
  - `frontend/js/icons.js`: bổ sung bộ SVG icon đầy đủ cho băng chuyền, khung tài liệu, bảng viết và thư viện (0 emoji).
  - `frontend/js/api.js`: bổ sung toàn bộ endpoint v2.1 (Thư viện quản lý được + Bảng viết `.pnote`/PNG), hỗ trợ `ApiClientError.data` (nhận `server` khi 409) và `keepalive`.
  - `frontend/js/components/carousel.js`: thanh câu hỏi băng chuyền 1 dòng cố định (`sticky`), hiệu ứng thu phóng theo khoảng cách (`--d`), mặt nạ mờ 2 mép, hỗ trợ chuột/cảm ứng/`scrollend` + fallback 130ms, tab cuối `Nộp bài` (bỏ hẳn thanh nổi `.bottom-bar`), tách sẵn hàm thuần `computeCenterIndex` & `computeItemDistance`.
  - `frontend/js/components/refpane.js`: khung tài liệu dùng chung cho màn Làm bài và Bảng viết — hỗ trợ kéo mượt Pointer Events + nút nấc (`Thu gọn | 1/3 | 1/2 | 2/3 | Toàn khung`), chuyển đổi vị trí `Trái / Trên`, 3 tầng tài liệu + xem trước Markdown/PDF/ảnh trực tiếp, lưu trạng thái `localStorage` (`lms_refpane_v2`, kế thừa `lms_split_left_pct`).
  - `frontend/js/views/attempt.js`, `frontend/css/attempt.css`, `frontend/js/wb/ui.js` (stub Phase 2), `frontend/js/app.js`, `frontend/index.html`: giữ nguyên khung vỏ khi đổi câu hỏi (chỉ hoán đổi nội dung câu hỏi), thanh 3 tab `Soạn thảo | Bảng viết | Ảnh đính kèm`, tab `Nộp bài` tóm tắt tiến độ + xuất ảnh bảng viết lỗi thời trước khi nộp.
- **Kiểm chứng**:
  - Kiểm tra vệ sinh (0 emoji, 0 CDN), `node --check` toàn bộ JS mới/sửa, import chạy trực tiếp helper thuần của `carousel.js` & `refpane.js` bằng Node v22.
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 6.82s`.

### Phase 3: Bảng viết (Writeboard) A5 khóa trang, tự lưu & đồng bộ nháp, xuất PNG 2x
- **Đã tạo/cập nhật**:
  - `frontend/js/wb/model.js` (module thuần, 0 DOM): giữ đủ chuẩn `.pnote` v2 (9 loại `k` kể cả `image` và bút dạ quang `h:true`, v1->v2, bảo toàn khóa `meta` lạ), các hằng số `HOLD_MS=550`, `GRID=32`, `MAX_UNDO=200`, `PX_PER_CM=96/2.54`, `PAGE_FORMATS` A5 (`559x794`, `794x559`, `free`), kiểm tra/kẹp biên trang A5, `HistoryStack` 200 bước (gom sửa thuộc tính 0.8s), `resolveDraftConflict` cho đồng bộ chéo thiết bị.
  - `frontend/js/wb/canvas.js`: động cơ vẽ 2 lớp `<canvas>` HiDPI (`devicePixelRatio`), `PointerEvent` + `getCoalescedEvents()` + `pressure`, làm mượt 0.35, giữ 550ms nắn thẳng, `Shift` ép góc 15°/vuông, tẩy theo nét (1 bước Undo), chọn/di chuyển/đổi cỡ/kéo tay cầm thước & thước đo góc, ô nhập chữ nổi không dùng `innerHTML`, khóa trang A5 (cắt theo mép, kẹp cuộn/di chuyển, zoom 50%–400%, chụm 2 ngón, `Ctrl+wheel`, `Chỉ bút`), `exportPagePng` (A5 2x = `1118x1588` / `1588x1118`, tự do <= 1600px) và `renderPageThumb`.
  - `frontend/js/wb/store.js`: IndexedDB `lms_wb` (`drafts` + `backups` tối đa 3 bản, dự phòng RAM nếu bị chặn), lưu cục bộ chống dồn ~600ms, đồng bộ server `PUT .../board` với `base_rev` (rảnh ~2.5s / tối đa 15s / đóng / `visibilitychange` / `pagehide` keepalive <= 58 KB), lùi dần khi mất mạng & tự đồng bộ khi `online`, khôi phục bản dự phòng khi có xung đột `409`.
  - `frontend/js/wb/toolbar.js`: thanh công cụ đúng MỘT tầng trượt ngang đáy màn hình (~54px, `overflow-x: auto; scroll-snap-type: x proximity`, gradient mờ 2 mép), nhóm theo thứ tự đặc tả, chỉnh nét ngữ cảnh ngay trong hàng, 1 popover `Thêm` gọn và đầy đủ phím tắt (`V P H E L A R O T U I G`, `Space`, `[ ]`, `Ctrl+Z/Y`, `Ctrl+9`, `Del`, `Esc`, `?`).
  - `frontend/js/wb/ui.js`, `frontend/css/board.css`, `frontend/index.html`, `frontend/js/views/review.js`, `frontend/js/views/result.js`: lớp phủ toàn màn hình tích hợp `RefPane` (tab `Đề bài` mặc định, thu gọn trên điện thoại đứng), thanh trạng thái đồng bộ & thanh xung đột 1 dòng, xuất ảnh nguyên tử (`POST .../board/images` qua `rev`/`page_count`/`page_i`), hiển thị ảnh bảng viết kèm nhãn `Bảng viết · Trang n` ở màn Chờ chấm và Kết quả.
  - `tests/js/pnote_model.test.mjs`, `tests/js/draft_sync.test.mjs`, `tests/js/layout_helpers.test.mjs`.
- **Kiểm chứng**:
  - `node --check` toàn bộ JS mới/sửa: đạt.
  - `node --test tests/js/*.test.mjs`: `17 passed, 0 failed` (366ms).
  - Kiểm tra vệ sinh (0 emoji, 0 CDN): `HYGIENE_OK`.
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 6.47s`.

### Phase 4: Giao diện Thư viện 3 tầng quản lý được & tích hợp Môn học / Bài học
- **Đã tạo/cập nhật**:
  - `frontend/js/views/library.js`, `frontend/css/library.css`: trang `#/library` quản lý đầy đủ 3 tầng (`Dùng chung`, `Môn học · <tên>`, `Bài học · <mã> <tên>`), lọc theo phạm vi/môn/bài phụ thuộc nhau và lưu trạng thái trên hash query (`#/library?scope=...&subject=...&lesson=...`), tìm kiếm trễ 250ms không phân biệt dấu, lọc loại tệp, xem trước trực tiếp (Markdown/PDF >= 65dvh/ảnh), đổi tên hiển thị, đặt/bỏ mặc định (tầng bài), xóa mềm + tab `Thùng rác` có khôi phục và ghi chú xóa hẳn `courses/_trash/`, hộp thoại tải nhiều tệp kèm tiến độ & báo lỗi từng tệp + tab soạn/xem trước Ghi chú Markdown, nút nổi `+ Thêm` & menu `...` gọn trên điện thoại.
  - `frontend/js/router.js`, `frontend/js/app.js`, `frontend/index.html`: bổ sung mục điều hướng `Thư viện` (giữa `Trang chủ` và `Đồng bộ`), nạp `css/library.css`, bổ sung `'library'` vào danh sách tự tải lại khi Auto-Sync cập nhật.
  - `frontend/js/views/subject.js`: tab `Thư viện` hiện đủ 3 tầng (Dùng chung, Môn học, nhóm từng bài tầng 3) kèm số đếm và liên kết `Quản lý trong Thư viện` đã lọc sẵn môn.
  - `frontend/js/views/lesson.js`: tab `Tài liệu` gộp đủ 3 tầng (`with_parents=1`), nút `Thêm tài liệu cho bài này` mở hộp thoại tải lên đặt sẵn phạm vi bài và liên kết `Quản lý trong Thư viện`.
- **Kiểm chứng**:
  - `node --check`: đạt.
  - `node --test tests/js/*.test.mjs`: `17 passed, 0 failed`.
  - Kiểm tra vệ sinh (0 emoji, 0 CDN): `HYGIENE_OK`.
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 6.33s`.

### Phase 5: Kiểm chứng đầu-cuối (Playwright headless), Migration 002, tài nguyên & dọn dẹp
- **Các lỗi thực tế phát hiện & sửa trong quá trình E2E + rà soát ảnh chụp**:
  - `frontend/js/wb/model.js`, `tests/js/pnote_model.test.mjs`: chuẩn hóa khóa gốc `.pnote` v2 là `"version": 2` (khớp `pnote.schema.json` và `backend/boards.py`).
  - `frontend/js/wb/toolbar.js`, `frontend/css/board.css`: dùng `classList.add('wb-toolbar-wrap')` thay vì ghi đè `.wb-footer`; cố định bố cục `.wb-body.ref-layout` (`align-items: stretch`, `.ref-pane` không sticky trong overlay, tường minh `[hidden] { display: none !important }`); thu gọn `.wb-header` trên `@media (max-width: 600px)` để không cắt nút `Đóng` ở `375px`.
  - `frontend/js/wb/canvas.js`: sửa xung đột mất tiêu điểm của `.wb-text-editor` khi `pointerup` ngay sau `pointerdown`, tự căn lại khổ A5 (`fitPage`) khi khung nhìn đổi bề rộng > 40px nếu người dùng chưa zoom tay.
  - `frontend/css/attempt.css`, `frontend/js/components/refpane.js`: thêm `flex-shrink: 0` cho `.ref-pane-header`, sửa biểu thức chiều cao `dock-top` bằng biến không đơn vị `--ref-pct`, tự thích ứng neo Trái/Trên theo kích thước khung nhìn khi chưa khóa tay (`dockManual`).
  - `frontend/css/base.css`, `frontend/index.html`: nâng `z-index` của `.toast-root` lên `120` (hiển thị trên `.wb-overlay` `90`), thêm favicon SVG inline loại bỏ lỗi 404 `/favicon.ico`.
- **Kết quả kiểm thử chốt**:
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 6.20s`.
  - `node --test tests/js/*.test.mjs`: `17 passed, 0 failed in 301.14ms`.
  - Kiểm tra vệ sinh (`frontend/`): `HYGIENE_OK` (0 emoji, 0 CDN).
  - Playwright headless (`/usr/bin/google-chrome` + `PLAYWRIGHT_NODEJS_PATH=$(which node)`) trên `lms-hub-dev` (`http://127.0.0.1:8201`, 3 viewport `375x812`, `820x1180`, `1280x800`): đạt toàn bộ kịch bản (`initial_load_ms: 1000.0`, nhập `CHEM201`, băng chuyền + không còn `.bottom-bar`, `RefPane` nấc/kéo/đổi neo/nhớ `localStorage`, Bảng viết A5 `559x794` đủ công cụ + trang 2 + tải lại còn nguyên + thanh công cụ 1 tầng cao `54px`/1 hàng trượt ngang trên `375px` + xuất PNG `1118x1588`, đồng bộ chéo thiết bị 2 context + xung đột `409` & khôi phục + mất mạng -> có mạng, nộp bài ra `.md` + `Q02_board.pnote` + `Q02_board_p{1,2}.png` -> dán JSON chấm -> Kết quả hiện ảnh bảng viết, Thư viện tải `.md`/`.pdf`/`.png` + chặn `.exe` + ghi chú Markdown + đổi tên hiển thị + đặt mặc định + xóa mềm/khôi phục + lọc URL + Import lại giữ nguyên `display_title` + tích hợp Môn học/Bài học 3 tầng); `UNEXPECTED_CONSOLE_ERRORS: []`.
  - Tiền tố `/lms` & Tailscale (`https://vps-las-vegas.tailb2e7d8.ts.net`): `/lms`, `/lms/`, `/lms/api/health`, `/lms/css/{attempt,board,library}.css`, `/lms/js/wb/ui.js`, `/lms/js/views/library.js` đều trả `HTTP 200`.
  - Thử migration `002_library_boards` trên bản sao `data/lms.db` thật: trước `['001_init']` -> sau `['001_init', '002_library_boards']`, toàn bộ 16 bảng cũ giữ nguyên 100% số dòng (`subjects: 5`, `lessons: 1`, `questions: 2`, `resources: 2`, `attempts: 2`, `answers: 4`, `exports: 3`, `legacy_assignments: 8`, `legacy_subjects: 4`, `mcq_options: 4`, `rubric_criteria: 3`, `sync_logs: 3`, ...), thêm bảng `boards: 0`, `PRAGMA foreign_key_check = []`.
  - Tài nguyên: `lms-hub-dev` RAM `51.89MiB / 768MiB (6.76%)`, CPU `0.50%`, kích thước image `264.9 MB`, `frontend/` `1.1 MB`.
  - 9 ảnh chụp màn hình nén (<= 300 KB mỗi ảnh) lưu tại `docs/screens/`: `attempt-{375,820,1280}.png` (45K/53K/110K), `board-{375,820,1280}.png` (34K/49K/64K), `library-{375,820,1280}.png` (64K/136K/124K).
  - Đã dọn sạch container/image dev (`lms-hub-dev`, `lms-hub:dev`), `data-dev/`, `drive_data_dev/`, `/tmp/pw-venv`, `/tmp/gas-ref`, `/tmp/lms-mig002`, `/tmp/lms-e2e-files`, khởi động lại production `lms-hub` (`GET /api/health` trả `200 OK`, `db_ok: true`, `drive_writable: true`).

---

## Vòng 3 (ui3): Workspace STEM, Tổng quan câu hỏi, Tài liệu thông minh (2026-12-15)

### Phase 0: Chuẩn bị
- **Nhánh**: `feat/ui3-workspace` tách từ `main` (`205b845`).
- **Mốc kiểm thử trước khi sửa**:
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 7.04s`.
  - `node --test tests/js/*.test.mjs`: `17 passed, 0 failed in 345.15ms`.
- **Tài liệu đã lưu**: `docs/04-prompt-agy-ui3.md` (bản sao đặc tả v3), `docs/UI3_PLAN.md` (kế hoạch kiến trúc & sở hữu tệp Phase 0–8).

### Phase 1: Nút “Tổng quan câu hỏi” trên thanh chuyển câu
- **Đã tạo/cập nhật**:
  - `frontend/js/icons.js`: thêm icon `windowGrid`.
  - `frontend/js/components/carousel.js`: thêm nút cuối `.q-rail` (`#rail-overview-btn`, ngăn bởi `.q-rail-sep`), xuất `getOverviewButton()`/`getRailEl()`/`focusActiveItem()`, mở rộng bỏ qua phím tắt khi có `.modal-backdrop, .ui3-popover-open`.
  - `frontend/js/components/qoverview.js`: xuất các hàm thuần `excerptFromPrompt`, `buildOverviewItems` (ẩn `verdict` ở chế độ `exam`), `filterOverviewItems`, `nextGridIndex` và UI portal `createQuestionOverview` (`z-index: 55`, popover máy tính `>= 700px` / bottom sheet `< 700px`, lazy KaTeX lô 6 thẻ + cache, lọc 4 trạng thái, `Alt+Q`, `Esc`, điều hướng mũi tên lưới thẻ, `refresh()` tại chỗ).
  - `frontend/js/views/attempt.js`, `frontend/css/attempt.css`, `tests/js/qoverview.test.mjs`.
- **Kiểm chứng**:
  - `node --check` & vệ sinh (`HYGIENE_OK`, 0 emoji, 0 CDN).
  - `node --test tests/js/*.test.mjs`: `21 passed, 0 failed in 495.58ms`.
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 7.01s`.

### Phases 2–7: Soạn thảo STEM, Máy tính & `mhchem`, Menu công thức & Bảng, Tài liệu thông minh, Chế độ Zen, Hộp công cụ nổi Bảng viết
- **Phase 2 (`27bf4a3`)**: Tạo `frontend/js/editor/{textarea-kit,preview,paste-image,stem-editor}.js`, `frontend/css/editor.css`, cập nhật `views/attempt.js`, `md.js`, `icons.js`, `index.html`; bổ sung `tests/js/{textarea_kit,paste_image}.test.mjs`. Hỗ trợ thanh định dạng, phím tắt `Ctrl+B/I/U/Z/Y/S`, chế độ `Soạn | Tách đôi | Xem trước` debounce 180ms, tự kéo giãn ô nhập, dán ảnh PNG/JPEG/WebP trực tiếp từ clipboard.
- **Phase 3 (`ac26823`)**: Nạp cục bộ `frontend/vendor/katex/mhchem.min.js@0.16.11` (ghi nguồn & SHA-256 trong `frontend/vendor/README.md`, 0 CDN), tạo `frontend/js/editor/{calc,calc-trigger}.js` (bộ phân tích biểu thức thuần không `eval`/`Function`, hỗ trợ hằng số STEM và `/=` / `==`) + `tests/js/calc.test.mjs`.
- **Phase 4 (`0838c58`)**: Tạo `frontend/js/editor/{formula-catalog,snippets,formula-menu,table-kit}.js` + `tests/js/{snippets,table_kit,formula_catalog}.test.mjs`. Hỗ trợ menu công thức 3 cột (Toán/Lý/Hóa/Chung, `Alt+M`, tìm không dấu), phiên tab-stop nhảy `Tab`/`Shift+Tab`, chèn bảng thường & bảng ICE + điều hướng/thêm hàng trong bảng.
- **Phase 5 (`9a83fef`)**: Tạo `frontend/js/components/{doc-toc,doc-search,docviewer}.js`, `frontend/css/docs.css`, `tests/js/{doc_toc,doc_search}.test.mjs`, cập nhật `components/refpane.js`. Hỗ trợ mục lục suy từ heading có đồng bộ vị trí cuộn, tìm kiếm trong tài liệu không phân biệt dấu (`Ctrl+F` trong cột tài liệu), tab động đa tài liệu nhớ vị trí cuộn và phím tắt `Ctrl+\` theo ngăn xếp `RefPane`.
- **Phase 6 (`466df99`)**: Tạo `frontend/js/components/zen.js`, `tests/js/zen.test.mjs`, cập nhật `views/attempt.js`, `wb/ui.js`, `css/attempt.css`. Hỗ trợ chế độ Zen (`Alt+Z`, tự ẩn thanh đầu, hotzone mép trên, nút `Ghim`/`Bỏ ghim`, tự căn vị trí popover).
- **Phase 7 (`603299b`)**: Tạo `frontend/js/wb/dock.js`, `tests/js/dock_geometry.test.mjs`, cập nhật `wb/toolbar.js`, `wb/ui.js`, `css/board.css`. Kích hoạt hộp công cụ nổi hút 4 cạnh + xuyên nét khi đặt bút trên viewport `>= 700px`; giữ nguyên thanh công cụ đáy 1 tầng `54px` của ui2 trên điện thoại `< 700px` và không đụng `wb/canvas.js`.

### Phase 8: Rà soát, sửa lỗi tinh chỉnh, kiểm chứng E2E 3 viewport, tài nguyên & khôi phục sạch
- **Các lỗi phát hiện & sửa trong quá trình rà soát và E2E**:
  - `frontend/js/views/attempt.js`: chuyển `unsubscribeZen()` và thoát Zen từ `scheduleAutosave()` ra đúng hàm cleanup khi unmount view, khắc phục lỗi tự thoát Zen và mất đồng bộ nút `Ghim` sau lần tự lưu đầu tiên.
  - `frontend/js/components/zen.js`: gỡ mã chẩn đoán tạm; chặn `Escape` thoát Zen khi đang đóng popover/mục lục/thanh tìm kiếm; bỏ tiêu điểm trên `.topbar/.attempt-topbar` và lắng nghe `focusout` khi bấm `Bỏ ghim` (`pinZen(false)`) để thanh đầu tự ẩn sau 1.8 giây.
  - `frontend/js/components/carousel.js`: xóa dấu tương tác `lastUserRailInteraction` trong `goTo()` và bỏ qua `onScrollSettled()` khi thanh rail không tràn ngang (`scrollWidth <= clientWidth + 4`) hoặc không có tương tác người dùng gần đó — khắc phục lỗi nhảy câu ngoài ý muốn sang tab `Nộp bài` trên `1280px` khi bố cục đổi chiều cao (ví dụ sau khi dán ảnh).
  - `frontend/js/md.js` & `tests/js/md_security.test.mjs`: giữ thẻ `<img>` hợp lệ cho hình minh họa học liệu nội bộ (`api/files/`, `/lms/api/files/`, `data:image/...;base64,`) thông qua hàm thuần `stripUnsafeImages()` thay vì cấm toàn bộ thẻ `img`, đồng thời chặn tuyệt đối payload XSS kiểu `<img src=x onerror=alert(1)>` (0 thực thi, 0 lỗi mạng 404).
  - `frontend/js/editor/calc-trigger.js` & `frontend/js/editor/stem-editor.js`: giữ bản sửa import `applyEdit` từ `textarea-kit.js` và gắn/gỡ đúng `keydown` listener trên `textarea`.
  - `frontend/css/editor.css` & `frontend/css/docs.css`: bổ sung `[hidden] { display: none !important; }` cho chip trạng thái bảng/lỗi/popover trợ giúp, xếp dọc mục công thức trên `< 700px` tránh cắt phương trình hóa học dài ở `375px`, giới hạn chiều cao `.doc-toc-menu` và tinh chỉnh kiểu thẻ tab tài liệu động `.ref-pane-tab-wrap`.
- **Kết quả kiểm chứng chốt**:
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 6.63s`.
  - `node --test tests/js/*.test.mjs`: `65 passed, 0 failed in 1702.06ms`.
  - `node --check` & kiểm tra vệ sinh (`frontend/`): `NODE_CHECK_OK`, `HYGIENE_OK` (0 emoji, 0 CDN); 0 thay đổi trên đường dẫn bảo vệ (`backend/`, `scripts/`, `.github/`, `Dockerfile`, `docker-compose*.yml`, `docs/API.md`).
  - Playwright headless (`/usr/bin/google-chrome`) trên `lms-hub-dev` (`http://127.0.0.1:8201`, đủ 3 viewport `375x812`, `820x1180`, `1280x800`): **152/152 checks PASS**, `console_errors: []`, `failed_requests: []`, 0 tràn ngang trên mọi viewport, 0 `.katex-error`, kiểm tra đủ Tổng quan câu hỏi, Soạn thảo STEM + dán ảnh clipboard, Máy tính `/=` & `==`, `mhchem` + Menu công thức 3 cột, Bảng ICE, Tài liệu thông minh (TOC + tìm kiếm không dấu + tab động + nhớ cuộn + `Ctrl+\`), Zen (hotzone/ghim/bỏ ghim/ẩn thanh), Hộp công cụ nổi 4 cạnh Bảng viết trên `820`/`1280` & giữ nguyên thanh đáy 1 tầng `54px` trên `375`, XSS an toàn.
  - Tiền tố `/lms` trên `lms-hub-dev`: `/lms/api/health`, `/lms/`, `/lms/css/editor.css`, `/lms/css/docs.css`, `/lms/vendor/katex/mhchem.min.js` đều trả `HTTP 200`.
  - 15 ảnh chụp màn hình nén (`<= 300 KB` mỗi ảnh, thực tế `15K–51K`) lưu tại `docs/screens/`:
    `ui3-overview-{375,820,1280}.png`, `ui3-editor-{375,820,1280}.png`, `ui3-formula-{375,820,1280}.png`, `ui3-docs-{375,820,1280}.png`, `ui3-zen-{375,820,1280}.png`.
  - Tài nguyên đo thật trên `lms-hub-dev`: CPU `0.28%`, RAM `43.12MiB / 768MiB (5.62%)`.
  - Đã dọn sạch container/image dev (`lms-hub-dev`, `lms-hub:dev`), `data-dev/`, `drive_data_dev/`, `/tmp/pw-venv`, `/tmp/lms-e2e-files`, `docs/CODEX_HANDOFF_UI3.md` và khởi động lại container production `lms-hub` (`GET http://127.0.0.1:8201/api/health` trả `200 OK`).

---

## Tinh chỉnh UX sau triển khai v3 (`fix/ui3-polish`, 2026-12-15)

- **Nhánh**: `fix/ui3-polish` tách từ `main` (`7670632`).
- **Các thay đổi đã thực hiện**:
  - **Chế độ Zen không còn lộ thanh trên** (`frontend/css/attempt.css`): tách `.topbar` (`height: 56px`) và `.attempt-topbar` (`top: 56px`) ra `position: fixed` khi bật `html.zen`, ẩn hoàn toàn khỏi khung hình (`transform`, `opacity: 0`, `visibility: hidden`, `pointer-events: none`), trượt xuống xếp tầng sạch sẽ khi kích hoạt `zen-reveal`, đồng thời tắt bắt chuột trên `.zen-hotzone` khi thanh đang mở.
  - **Bỏ thanh trượt ngang ở hộp công cụ soạn thảo STEM** (`frontend/css/editor.css`, `frontend/js/editor/stem-editor.js`): chuyển `.stem-toolbar` sang `flex-wrap: wrap; overflow: visible;` với kích thước nút gọn hơn và tự tính `top` cho `.stem-help-popover` theo chiều cao thực tế của thanh công cụ.
  - **Sửa lỗi cắt và không cuộn được công thức ở dưới trong khung Công thức** (`frontend/css/editor.css`, `frontend/js/editor/formula-menu.js`): chuyển `.formula-popover` sang `display: flex; flex-direction: column; overflow: hidden;`, cố định `grid-template-rows: minmax(0, 1fr)` cho `.formula-miller` và `min-height: 0; height: 100%; overflow-y: auto;` cho từng `.formula-col` (và `.formula-mobile-list` trên `< 700px`), gọi `place()` sau `render()` đo chiều cao thực để không tràn đáy khung nhìn.
  - **Thanh công cụ Bảng viết cố định 2 chế độ (`Trên` / `Phải`), bỏ nút kéo nổi** (`frontend/js/wb/dock.js`, `frontend/js/wb/toolbar.js`, `frontend/js/wb/ui.js`, `frontend/css/board.css`, `frontend/js/icons.js`): gỡ hoàn toàn `.wb-dock-grip`, `.wb-dock-current` và chế độ thu gọn 4 màu; dàn đủ 8 công cụ và toàn bộ 9 ô màu + màu gần đây trong thanh cố định không che canvas (`wb-dock-top` dàn ngang phía trên hoặc `wb-dock-right` dạng cột 2 làn `100px` bên phải), chuyển nhanh bằng cặp nút `Trên | Phải` trên thanh tiêu đề (lưu `localStorage`), giữ nguyên thanh đáy 1 tầng `54px` trên điện thoại `< 700px`.
  - **Khoanh/kéo vùng chữ nhật chọn nhiều đối tượng trên Bảng viết** (`frontend/js/wb/model.js`, `frontend/js/wb/canvas.js`, `frontend/js/wb/toolbar.js`, `frontend/js/wb/ui.js`): kéo trên vùng trống khi bật công cụ Chọn (`V`) để vẽ khung chữ nhật nét đứt chọn đồng thời nhiều nét/hình/chữ (hỗ trợ `Shift` thêm/bớt, `Ctrl+A` chọn tất cả), di chuyển nhóm kẹp trong trang A5, đổi cỡ nhóm theo tỷ lệ, đổi màu/độ dày/độ mờ hàng loạt, nút xóa đối tượng chọn ngay trên thanh công cụ và hoàn tác 1 bước.
  - **Cập nhật unit test** (`tests/js/dock_geometry.test.mjs`, `tests/js/pnote_model.test.mjs`).
- **Kết quả kiểm chứng**:
  - `.venv/bin/pytest -q`: `50 passed, 1 warning in 6.74s`.
  - `node --test tests/js/*.test.mjs`: `66 passed, 0 failed in 1652.26ms`.
  - `node --check`, vệ sinh (`HYGIENE_OK`, 0 emoji, 0 CDN) và đường dẫn bảo vệ (`PROTECTED_PATHS_CLEAN`): đạt.
  - Playwright headless trên server cô lập cổng `8209` (3 viewport `1280x800`, `820x1180`, `375x812`): đạt toàn bộ 5 kịch bản (0 console error, 0 failed request, 0 tràn ngang), đã rà soát trực quan 6 ảnh chụp và dọn sạch `/tmp/ui3-polish-e2e`, `/tmp/pw-venv`. Container production `lms-hub` trên `8201` hoạt động liên tục không gián đoạn.

---

## Tính năng Mục lục JSON tùy biến cho PDF, Docs và Bài giảng (`feat/custom-json-toc`, 2026-12-15)

- **Nhánh**: `feat/custom-json-toc` tách từ `main` (`b923970`).
- **Backend & Lưu trữ**:
  - `backend/migrations/003_document_tocs.sql`: bổ sung 4 cột nullable (`resources.toc_json`, `resources.toc_rel_path`, `lessons.lecture_toc_json`, `lessons.lecture_toc_rel_path`).
  - `backend/toc.py`: đặc tả & xác thực chuẩn JSON `schema_version: "1.0"` (cây tối đa 5 cấp / 500 mục, `page_offset` cho PDF, `anchor`/`heading`/`match`/`line` cho Markdown/TXT/Bài giảng, hỗ trợ cả sidecar 1-1 lẫn manifest gộp `documents`), ghép khớp tự động theo ưu tiên: trường `target` -> `<ten-tep>.toc.json` -> `<stem>.toc.json` -> `toc.json`/`_toc.json`.
  - `backend/importer.py`: ẩn `*.toc.json`/`toc.json`/`_toc.json` khỏi danh sách tài nguyên thường, tự ghép khớp cho cả 3 tầng thư viện và `lecture.md`, giữ tương thích hoàn toàn với `watcher.py` Auto-Sync; lỗi cú pháp JSON chỉ ghi cảnh báo `sync_logs` không làm hỏng lần nạp môn học.
  - `backend/library.py`, `backend/service.py`, `backend/schemas.py`, `backend/main.py`: bổ sung 6 endpoint CRUD (`/api/library/{id}/toc` và `/api/lessons/{subject_id}/{code}/lecture/toc`) chạy qua khóa `AutoSyncManager.run_library_mutation`, hỗ trợ tải kèm `*.toc.json` ở `POST /api/library/upload` (vẫn từ chối `.json` thường), giữ nguyên chống rò rỉ đáp án và di chuyển/khôi phục sidecar cùng thùng rác.
- **Frontend**:
  - `frontend/js/components/doc-toc.js`: bổ sung `normalizeCustomToc`, `filterTocItems`, `resolveMarkdownTarget`, `buildPdfPageUrl`, `parseTocJsonText`, `TOC_TEMPLATES`.
  - `frontend/js/components/toc-modal.js`: hộp thoại chọn tệp `.toc.json`, dán/chỉnh sửa JSON kiểm tra trực tiếp, chèn/tải mẫu chuẩn PDF & Bài giảng.
  - `frontend/js/components/docviewer.js`, `frontend/css/docs.css`: nâng cấp `mountDocViewer` (Markdown, `.txt` đánh số dòng, Bài giảng — hỗ trợ cây thu gọn/lọc nhanh, nhảy theo heading/match/line có nhấp nháy nổi bật) và bổ sung `mountPdfViewer` (mục lục JSON, nhảy trang PDF tin cậy qua iframe mới + ô nhập số trang nhanh + đồng bộ `Mở tab mới`).
  - Gắn đồng bộ vào `frontend/js/components/refpane.js`, `frontend/js/views/lesson.js` (nâng cấp tab `Bài giảng`), `frontend/js/views/subject.js` (`openResourcePreviewModal`), `frontend/js/views/library.js` (huy hiệu `Mục lục (n)` & nút `Mục lục JSON`), `frontend/js/api.js`, `frontend/js/state.js` (an toàn khi import trong Node).
- **Tài liệu**: tạo `docs/TOC_SCHEMA.md` (chuẩn JSON, quy ước đặt tên & câu lệnh mẫu cho Gemini), cập nhật `docs/API.md` và `docs/ARCHITECTURE.md`.
- **Kết quả kiểm chứng**:
  - `.venv/bin/pytest -q`: `54 passed, 1 warning in 6.97s` (gồm 50 test cũ + 4 nhóm test mới trong `tests/test_toc.py`).
  - `node --test tests/js/*.test.mjs`: `69 passed, 0 failed in 1612.30ms`.
  - Thử migration `003_document_tocs` trên bản sao cô lập `data/lms.db`: `['001_init', '002_library_boards'] -> ['001_init', '002_library_boards', '003_document_tocs']`, giữ nguyên 100% số dòng (`subjects: 5, lessons: 1, resources: 2, attempts: 2, answers: 4`), `PRAGMA foreign_key_check = []`.
  - Kiểm tra cú pháp, vệ sinh & ranh giới: `NODE_CHECK_OK`, `HYGIENE_OK` (0 emoji, 0 CDN), `PROTECTED_PATHS_CLEAN`.
  - Playwright headless trên cổng cô lập `8209` (`1280x800` & `375x812`): đạt đủ kịch bản Bài giảng JSON TOC + nhảy `match`, PDF 5 trang + `page_offset: 1` nhảy đúng `?p=4#page=4` & `?p=3#page=3`, ẩn `.toc.json` khỏi danh sách, huy hiệu `Mục lục (4)` & hộp thoại nạp JSON trên Thư viện (0 console error, 0 tràn ngang). Đã dọn sạch `/tmp/toc-e2e` và `/tmp/pw-venv`; container production `lms-hub` trên `8201` vẫn chạy `healthy`.
