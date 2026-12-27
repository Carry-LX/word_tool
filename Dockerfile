FROM python:3.12-slim-bookworm

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_DEFAULT_TIMEOUT=120 \
    TZ=Asia/Shanghai

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        fontconfig \
        fonts-liberation \
        fonts-noto-cjk \
        libgomp1 \
        libreoffice-writer-nogui \
        poppler-utils \
        tini \
    && rm -rf /var/lib/apt/lists/*

COPY deploy/fonts.conf /etc/fonts/local.conf
RUN fc-cache -f

WORKDIR /app

ARG PIP_INDEX_URL
COPY requirements.txt /app/requirements.txt
RUN python -m pip install --retries 5 -r /app/requirements.txt

COPY . /app

RUN mkdir -p /app/processed /app/external_data /app/outputs /app/logs /tmp/word_tool \
    && chmod +x /app/deploy/docker-entrypoint.sh

ENV REPORT_DEMO_HOST=0.0.0.0 \
    REPORT_DEMO_PORT=8776 \
    REPORT_DEMO_OPEN_BROWSER=0 \
    TMPDIR=/tmp/word_tool

EXPOSE 8776
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=12 \
    CMD curl -fsS http://127.0.0.1:8776/api/health | grep -q subject-report-demo || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/app/deploy/docker-entrypoint.sh"]
