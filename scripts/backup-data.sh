#!/usr/bin/env bash
set -euo pipefail

export PATH="${HOME}/bin:/usr/local/bin:${PATH}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
DATA_DIR="${DATA_DIR:-${PROJECT_DIR}/data}"
DRIVE_MOUNT="${DRIVE_MOUNT:-${HOME}/drive-vegas}"
DEST_DIR="${DEST_DIR:-${DRIVE_MOUNT}/backups/lms-hub}"
KEEP_COUNT="${KEEP_COUNT:-7}"
CONTAINER_NAME="${CONTAINER_NAME:-lms-hub}"

STAGE_DIR=""

notify_error() {
  local msg="$1"
  if command -v hub-send >/dev/null 2>&1; then
    hub-send --level error "$msg" >/dev/null 2>&1 || true
  fi
}

cleanup() {
  if [[ -n "$STAGE_DIR" && -d "$STAGE_DIR" ]]; then
    rm -rf "$STAGE_DIR"
  fi
}

on_err() {
  local line_no="$1"
  echo "ERROR: lms-hub backup failed at line ${line_no}." >&2
  notify_error "lms-hub backup thất bại trên $(hostname -s) tại dòng ${line_no}."
}

trap cleanup EXIT
trap 'on_err "$LINENO"' ERR

# Safety check: if writing into ~/drive-vegas, verify the FUSE mount is active.
if [[ "$DEST_DIR" == "$DRIVE_MOUNT" || "$DEST_DIR" == "${DRIVE_MOUNT}/"* ]]; then
  if ! mountpoint -q "$DRIVE_MOUNT"; then
    echo "ERROR: ${DRIVE_MOUNT} is NOT mounted. Aborting backup to protect local root disk." >&2
    notify_error "lms-hub backup bị hủy: ${DRIVE_MOUNT} chưa được mount."
    exit 1
  fi
fi

TIMESTAMP="$(date -u +%Y-%m-%d_%H%M%S)"
STAGE_DIR="$(mktemp -d)"
ARCHIVE_NAME="lms-hub-backup-${TIMESTAMP}.tar.gz"
BACKUP_METHOD=""

CONTAINER_RUNNING="$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null || echo "false")"

if [[ "$CONTAINER_RUNNING" == "true" ]]; then
  CONTAINER_TMP="/tmp/lms-backup-${TIMESTAMP}.db"
  echo "[backup] Container ${CONTAINER_NAME} is running; performing hot SQLite backup via sqlite3 .backup..."
  docker exec "$CONTAINER_NAME" sqlite3 /app/data/lms.db ".timeout 5000" ".backup '${CONTAINER_TMP}'"
  docker cp "${CONTAINER_NAME}:${CONTAINER_TMP}" "${STAGE_DIR}/lms.db"
  docker exec "$CONTAINER_NAME" rm -f "${CONTAINER_TMP}"
  BACKUP_METHOD="docker-exec-sqlite3"
else
  HOST_DB="${DATA_DIR}/lms.db"
  if [[ ! -f "$HOST_DB" ]]; then
    echo "ERROR: Container ${CONTAINER_NAME} is not running and ${HOST_DB} does not exist." >&2
    exit 1
  fi
  echo "[backup] Container ${CONTAINER_NAME} is stopped; performing online SQLite backup via host python3..."
  python3 - "$HOST_DB" "${STAGE_DIR}/lms.db" <<'PY'
import sqlite3
import sys

src = sqlite3.connect(sys.argv[1], timeout=15.0)
dst = sqlite3.connect(sys.argv[2])
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY
  BACKUP_METHOD="host-python-sqlite3"
fi

echo "[backup] Verifying SQLite integrity..."
INTEGRITY_RESULT="$(python3 - "${STAGE_DIR}/lms.db" <<'PY'
import sqlite3
import sys

conn = sqlite3.connect(sys.argv[1])
try:
    row = conn.execute("PRAGMA integrity_check;").fetchone()
    print(row[0] if row else "unknown")
finally:
    conn.close()
PY
)"

if [[ "$INTEGRITY_RESULT" != "ok" ]]; then
  echo "ERROR: SQLite integrity_check failed: ${INTEGRITY_RESULT}" >&2
  exit 1
fi

mkdir -p "${STAGE_DIR}/uploads"
if [[ -d "${DATA_DIR}/uploads" ]]; then
  cp -a "${DATA_DIR}/uploads/." "${STAGE_DIR}/uploads/" 2>/dev/null || true
fi

DB_BYTES="$(stat -c%s "${STAGE_DIR}/lms.db")"
UPLOADS_FILES="$(find "${STAGE_DIR}/uploads" -type f ! -name '.gitkeep' | wc -l | tr -d '[:space:]')"

cat > "${STAGE_DIR}/backup-manifest.txt" <<EOF
backup_utc=${TIMESTAMP}
hostname=$(hostname -s)
service=lms-hub
method=${BACKUP_METHOD}
integrity_check=${INTEGRITY_RESULT}
db_bytes=${DB_BYTES}
uploads_files=${UPLOADS_FILES}
EOF

echo "[backup] Creating archive ${ARCHIVE_NAME}..."
tar -C "$STAGE_DIR" -czf "${STAGE_DIR}/${ARCHIVE_NAME}" lms.db uploads backup-manifest.txt

mkdir -p "$DEST_DIR"
TMP_DEST="${DEST_DIR}/.${ARCHIVE_NAME}.tmp"
FINAL_DEST="${DEST_DIR}/${ARCHIVE_NAME}"

cp "${STAGE_DIR}/${ARCHIVE_NAME}" "$TMP_DEST"
mv "$TMP_DEST" "$FINAL_DEST"

echo "[backup] Saved archive to ${FINAL_DEST}"

echo "[backup] Rotating backups in ${DEST_DIR} (keeping ${KEEP_COUNT} latest)..."
mapfile -t BACKUPS < <(find "$DEST_DIR" -maxdepth 1 -type f -name 'lms-hub-backup-*.tar.gz' -printf '%f\n' | sort -r)
if (( ${#BACKUPS[@]} > KEEP_COUNT )); then
  for old_file in "${BACKUPS[@]:KEEP_COUNT}"; do
    echo "[backup] Removing old backup: ${old_file}"
    rm -f "${DEST_DIR}/${old_file}"
  done
fi

echo "[backup] Backup complete. Retained ${#BACKUPS[@]} (max ${KEEP_COUNT})."
