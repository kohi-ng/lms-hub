# lms-hub — Hệ thống học tập & làm bài tập đa môn

Khung hạ tầng chạy trên `vps-las-vegas` (Ubuntu 24.04 Spot VM, 4 GB RAM, 20 GB disk) sử dụng **FastAPI + SQLite (WAL)**, **Docker Compose**, **GHCR (`ghcr.io`)**, và **Tailscale Serve (`tailnet only`)**.

## Cấu trúc thư mục

```text
lms-hub/
├── backend/              # FastAPI API + SQLite WAL (/app/data/lms.db)
├── frontend/             # Giao diện tĩnh tối giản tối ưu mobile
├── data/                 # Bind mount -> /app/data (lms.db & uploads/)
├── scripts/
│   ├── deploy.sh         # Pull GHCR + restart + healthcheck + image prune + hub-send
│   └── backup-data.sh    # Hot SQLite backup + uploads -> ~/drive-vegas/backups/lms-hub/
├── .github/workflows/
│   └── build-ghcr.yml    # Build & push image lên ghcr.io khi push nhánh main
├── Dockerfile            # Multi-stage python:3.12-slim, non-root appuser
└── docker-compose.yml    # Loopback 127.0.0.1:8201:8000, mem_limit 768m
```

## Truy cập nội bộ (Tailnet Only)

- URL: `https://vps-las-vegas.tailb2e7d8.ts.net/lms/`
- Loopback nội bộ trên VPS: `http://127.0.0.1:8201`
- Healthcheck: `GET /api/health`
- Danh sách môn học mẫu: `GET /api/subjects`

## Chạy cục bộ (Build local)

```bash
cd ~/workspace/lms-hub
docker compose up -d --build
# Hoặc dùng script:
./scripts/deploy.sh --local
```

## Deploy từ GHCR

1. Đăng nhập GitHub CLI (cần quyền `read:packages`):
   ```bash
   gh auth login -s read:packages
   ```
2. (Tuỳ chọn) Tạo `.env` từ `.env.example` và điền `GITHUB_USER` (viết thường).
3. Chạy deploy:
   ```bash
   ~/workspace/lms-hub/scripts/deploy.sh
   ```

## Sao lưu & Phục hồi dữ liệu

- Chạy tay: `~/workspace/lms-hub/scripts/backup-data.sh`
- Tự động: systemd user timer `lms-backup.timer` (mỗi ngày lúc 02:30 UTC, `Persistent=true`).
- Lưu trữ: `~/drive-vegas/backups/lms-hub/` (xoay vòng giữ 7 bản gần nhất).
- Phục hồi: dừng container (`docker compose down`), giải nén bản `.tar.gz` vào `./data/` (xóa các tệp `-wal`/`-shm` cũ nếu còn), sau đó khởi động lại (`docker compose up -d`).
