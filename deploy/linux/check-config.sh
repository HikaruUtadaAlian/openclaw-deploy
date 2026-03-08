#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG_DIR="$ROOT_DIR/deploy/linux/runtime/config"

if [[ ! -d "$CONFIG_DIR" ]]; then
  echo "Config directory not found: $CONFIG_DIR"
  exit 1
fi

if command -v rg >/dev/null 2>&1; then
  rg -n '([A-Za-z]:\\\\|\\\\Users\\\\|C:/Users/)' "$CONFIG_DIR" || true
else
  grep -RInE '([A-Za-z]:\\|\\Users\\|C:/Users/)' "$CONFIG_DIR" || true
fi
