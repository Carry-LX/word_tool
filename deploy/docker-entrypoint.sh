#!/bin/sh
set -eu

mkdir -p /app/processed /app/external_data /app/outputs /app/logs "${TMPDIR:-/tmp/word_tool}"

required_coverage="/app/outputs/subject_coverage_audit/tongji_49_academic_degree_generation_coverage_after_supplement.csv"
if [ ! -f "$required_coverage" ]; then
  echo "ERROR: runtime data is not mounted under /app/outputs." >&2
  echo "Copy processed/, external_data/, and outputs/ into the directory configured by WORD_TOOL_RUNTIME_DIR." >&2
  exit 1
fi

exec gunicorn \
  --chdir /app/scripts \
  --workers 1 \
  --threads "${GUNICORN_THREADS:-8}" \
  --timeout "${GUNICORN_TIMEOUT:-600}" \
  --access-logfile - \
  --error-logfile - \
  --bind "0.0.0.0:${REPORT_DEMO_PORT:-8776}" \
  dashboard_wsgi:app
