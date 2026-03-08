#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BUNDLE_DIR="$ROOT_DIR/deploy/linux/bundles"
ENV_FILE="$ROOT_DIR/deploy/linux/.env"
RUNTIME_DIR="$ROOT_DIR/deploy/linux/runtime"

reassemble_if_split() {
  local target="$1"
  if [[ -f "$target" ]]; then
    return 0
  fi

  mapfile -t parts < <(find "$BUNDLE_DIR" -maxdepth 1 -type f -name "$(basename "$target").part*" | sort)
  if [[ ${#parts[@]} -eq 0 ]]; then
    return 0
  fi

  cat "${parts[@]}" > "$target"
}

cleanup_reassembled_file() {
  local target="$1"
  if find "$BUNDLE_DIR" -maxdepth 1 -type f -name "$(basename "$target").part*" | grep -q .; then
    rm -f "$target"
  fi
}

reassemble_if_split "$BUNDLE_DIR/linux.env.enc"
reassemble_if_split "$BUNDLE_DIR/openclaw-config.tar.gz.enc"
reassemble_if_split "$BUNDLE_DIR/openclaw-workspace.tar.gz.enc"

if [[ ! -f "$BUNDLE_DIR/linux.env.enc" ]]; then
  echo "Missing encrypted env bundle: $BUNDLE_DIR/linux.env.enc"
  exit 1
fi

if [[ -z "${OPENCLAW_BUNDLE_PASSPHRASE:-}" ]]; then
  read -r -s -p "Bundle passphrase: " OPENCLAW_BUNDLE_PASSPHRASE
  echo
fi
export OPENCLAW_BUNDLE_PASSPHRASE

mkdir -p "$RUNTIME_DIR"

openssl enc -d -aes-256-cbc -pbkdf2 \
  -pass env:OPENCLAW_BUNDLE_PASSPHRASE \
  -in "$BUNDLE_DIR/linux.env.enc" \
  -out "$ENV_FILE"
cleanup_reassembled_file "$BUNDLE_DIR/linux.env.enc"

if [[ -f "$BUNDLE_DIR/openclaw-config.tar.gz.enc" ]]; then
  openssl enc -d -aes-256-cbc -pbkdf2 \
    -pass env:OPENCLAW_BUNDLE_PASSPHRASE \
    -in "$BUNDLE_DIR/openclaw-config.tar.gz.enc" \
    | tar -xzf - -C "$RUNTIME_DIR"
  cleanup_reassembled_file "$BUNDLE_DIR/openclaw-config.tar.gz.enc"
fi

if [[ -f "$BUNDLE_DIR/openclaw-workspace.tar.gz.enc" ]]; then
  openssl enc -d -aes-256-cbc -pbkdf2 \
    -pass env:OPENCLAW_BUNDLE_PASSPHRASE \
    -in "$BUNDLE_DIR/openclaw-workspace.tar.gz.enc" \
    | tar -xzf - -C "$RUNTIME_DIR"
  cleanup_reassembled_file "$BUNDLE_DIR/openclaw-workspace.tar.gz.enc"
fi

echo "Restored encrypted bundles into deploy/linux/.env and deploy/linux/runtime/."
