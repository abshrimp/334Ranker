#!/usr/bin/env bash
set -euo pipefail
retry_setup() {
  local i max=${SETUP_ATTEMPTS:-3}
  [[ "$max" =~ ^[1-5]$ ]] || { echo 'Invalid SETUP_ATTEMPTS'; return 1; }
  for ((i=1;i<=max;i++)); do
    if "$@"; then return 0; fi
    if ((i<max)); then sleep "$((2*i))"; fi
  done
  return 1
}
python3 -m venv .venv
retry_setup .venv/bin/python -m pip install --disable-pip-version-check -r requirements-render.txt
# Prefer preinstalled Chrome; install only if absent.
if [[ ! -x "$CHROMIUM_PATH" ]]; then retry_setup brew install --cask google-chrome; fi
test -x "$CHROMIUM_PATH"
for font in font-noto-sans font-noto-sans-cjk-jp; do
  if ! brew list --cask "$font" >/dev/null 2>&1; then
    retry_setup brew install --cask "$font" || echo "::warning::Optional font $font unavailable; CSS fallback applies."
  fi
done
