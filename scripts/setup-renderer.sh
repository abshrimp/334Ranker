#!/usr/bin/env bash
set -euo pipefail
swift --version
retry_setup() {
  local i max=${SETUP_ATTEMPTS:-3}
  [[ "$max" =~ ^[1-5]$ ]] || { echo 'Invalid SETUP_ATTEMPTS'; return 1; }
  for ((i=1;i<=max;i++)); do
    if "$@"; then return 0; fi
    if ((i<max)); then sleep "$((2*i))"; fi
  done
  return 1
}
for font in font-noto-sans font-noto-sans-cjk-jp; do
  if ! brew list --cask "$font" >/dev/null 2>&1; then
    retry_setup brew install --cask "$font" || echo "::warning::Optional font $font unavailable; native font fallback applies."
  fi
done
