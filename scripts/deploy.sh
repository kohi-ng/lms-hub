#!/usr/bin/env bash
set -euo pipefail

export PATH="${HOME}/bin:/usr/local/bin:${PATH}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8201/api/health}"
LOCAL_BUILD="false"
NO_NOTIFY="false"

usage() {
  cat <<'EOF'
Usage: deploy.sh [OPTIONS]

Deploy lms-hub on vps-las-vegas via GHCR (default) or local build.

Options:
  --local       Build image locally instead of logging into ghcr.io and pulling
  --no-notify   Skip sending result notifications via hub-send
  -h, --help    Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local)
      LOCAL_BUILD="true"
      shift
      ;;
    --no-notify)
      NO_NOTIFY="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

notify() {
  local level="$1"
  local msg="$2"
  if [[ "$NO_NOTIFY" == "true" ]]; then
    return 0
  fi
  if command -v hub-send >/dev/null 2>&1; then
    hub-send --level "$level" "$msg" >/dev/null 2>&1 || true
  fi
}

cd "$PROJECT_DIR"

if [[ -f "${PROJECT_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${PROJECT_DIR}/.env"
  set +a
fi

if [[ "$LOCAL_BUILD" == "true" ]]; then
  echo "[deploy] Running local build and restart for lms-hub..."
  docker compose up -d --build --remove-orphans
  DEPLOY_SOURCE="local-build"
else
  if ! command -v gh >/dev/null 2>&1; then
    echo "ERROR: gh CLI is not installed." >&2
    notify "error" "lms-hub deploy thất bại: chưa cài gh CLI trên $(hostname -s)."
    exit 1
  fi

  if ! gh auth status >/dev/null 2>&1; then
    echo "ERROR: GitHub CLI is not authenticated. Run: gh auth login -s read:packages" >&2
    notify "error" "lms-hub deploy thất bại: gh chưa đăng nhập (chạy gh auth login -s read:packages)."
    exit 1
  fi

  GH_USER="${GITHUB_USER:-$(gh api user --jq .login)}"
  if [[ -z "$GH_USER" ]]; then
    echo "ERROR: Could not determine GitHub username." >&2
    notify "error" "lms-hub deploy thất bại: không xác định được GITHUB_USER."
    exit 1
  fi

  export GITHUB_USER
  GITHUB_USER="$(printf '%s' "$GH_USER" | tr '[:upper:]' '[:lower:]')"
  DEPLOY_SOURCE="ghcr.io/${GITHUB_USER}/lms-hub:latest"

  echo "[deploy] Logging in to ghcr.io as ${GH_USER}..."
  gh auth token | docker login ghcr.io -u "$GH_USER" --password-stdin

  echo "[deploy] Pulling ${DEPLOY_SOURCE}..."
  docker compose pull

  echo "[deploy] Restarting containers..."
  docker compose up -d --remove-orphans
fi

echo "[deploy] Waiting for ${HEALTH_URL} to report healthy..."
HEALTH_OK="false"
HEALTH_BODY=""
for attempt in $(seq 1 15); do
  if HEALTH_BODY="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null)"; then
    if printf '%s' "$HEALTH_BODY" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'; then
      HEALTH_OK="true"
      break
    fi
  fi
  echo "[deploy] Attempt ${attempt}/15 not ready yet, retrying in 2s..."
  sleep 2
done

if [[ "$HEALTH_OK" != "true" ]]; then
  echo "ERROR: Healthcheck failed at ${HEALTH_URL}." >&2
  docker compose logs --tail=50 lms-hub >&2 || true
  notify "error" "lms-hub deploy thất bại (${DEPLOY_SOURCE}): /api/health không phản hồi OK."
  exit 1
fi

echo "[deploy] Healthcheck OK: ${HEALTH_BODY}"
echo "[deploy] Pruning dangling Docker images to protect 20 GB disk..."
docker image prune -f

DISK_AVAIL="$(df -h / | awk 'NR==2 {print $4}')"
echo "[deploy] Done! Free disk on /: ${DISK_AVAIL}"
notify "success" "lms-hub deploy thành công (${DEPLOY_SOURCE}) trên $(hostname -s). /api/health OK · Ổ đĩa trống: ${DISK_AVAIL}."
