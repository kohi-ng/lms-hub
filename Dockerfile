# syntax=docker/dockerfile:1

FROM python:3.12-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /build

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt


FROM python:3.12-slim AS runtime

ARG APP_VERSION=2.0.0
ARG IMAGE_TAG=local-dev
ARG GIT_SHA=dev
ARG APP_UID=1001
ARG APP_GID=1002

LABEL org.opencontainers.image.title="lms-hub" \
      org.opencontainers.image.description="Multi-subject learning and homework hub" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"

RUN apt-get update \
    && apt-get install -y --no-install-recommends sqlite3 curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid "${APP_GID}" appgroup \
    && useradd --uid "${APP_UID}" --gid "${APP_GID}" --create-home --shell /usr/sbin/nologin appuser

WORKDIR /app

COPY --from=builder /opt/venv /opt/venv
COPY backend ./backend
COPY frontend ./frontend
COPY scripts/import_courses.py ./scripts/import_courses.py

RUN mkdir -p /app/data/uploads /app/drive_data /app/scripts \
    && chown -R appuser:appgroup /app

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_VERSION="${APP_VERSION}" \
    IMAGE_TAG="${IMAGE_TAG}" \
    GIT_SHA="${GIT_SHA}" \
    LMS_DB_PATH="/app/data/lms.db" \
    LMS_UPLOADS_DIR="/app/data/uploads" \
    LMS_DRIVE_DIR="/app/drive_data" \
    LMS_EXPORT_EXT="md" \
    LMS_EXPORT_MCQ_ONLY="false" \
    LMS_TZ_OFFSET_HOURS="7" \
    LMS_AUTO_SYNC_ENABLED="true" \
    LMS_AUTO_SYNC_INTERVAL_SEC="15" \
    LMS_AUTO_SYNC_DEBOUNCE_SEC="3"

USER appuser

EXPOSE 8000

CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
