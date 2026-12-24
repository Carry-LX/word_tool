#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
export REPORT_DEMO_OPEN_BROWSER=1
export PYTHONIOENCODING=utf-8
if [[ ! -x .venv/bin/python ]]; then
    print "Run setup_new_computer.command first."
    exit 1
fi
exec .venv/bin/python -B scripts/run_demo_dashboard.py
