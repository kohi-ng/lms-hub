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
