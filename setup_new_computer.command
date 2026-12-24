#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v uv >/dev/null; then
    print "Install uv first; see docs/MAC_DEPLOYMENT.md."
    exit 1
fi
if [[ ! -x .venv/bin/python ]]; then
    uv venv --python 3.12 .venv
fi
uv pip install --python .venv/bin/python --no-cache --only-binary :all: -r requirements.txt
exec .venv/bin/python -B tools/migration/setup_mac.py
