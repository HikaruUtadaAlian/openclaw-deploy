#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT_DIR/deploy/linux/.env"

log() {
  echo "[openclaw-do] $*"
}

require_root() {
  if [[ ${EUID:-0} -ne 0 ]]; then
    echo "Run as root." >&2
    exit 1
  fi
}

install_base_packages() {
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y ca-certificates curl git
}

install_docker_if_missing() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    return 0
  fi

  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
}

restore_runtime() {
  if [[ -z "${OPENCLAW_BUNDLE_PASSPHRASE:-}" ]]; then
    echo "OPENCLAW_BUNDLE_PASSPHRASE is required." >&2
    exit 1
  fi

  cd "$ROOT_DIR"
  bash deploy/linux/restore-bundles.sh
}

build_local_image_if_needed() {
  local image_name
  image_name="$(awk -F= '/^OPENCLAW_IMAGE=/{print $2}' "$ENV_FILE" | tail -n 1)"
  if [[ -z "$image_name" || "$image_name" == "openclaw:local" ]]; then
    cd "$ROOT_DIR"
    bash deploy/linux/build-local.sh "${image_name:-openclaw:local}"
  fi
}

start_stack() {
  cd "$ROOT_DIR"
  bash deploy/linux/start.sh
}

require_root
log "Installing prerequisites"
install_base_packages
install_docker_if_missing
log "Restoring encrypted runtime"
restore_runtime
log "Building image when required"
build_local_image_if_needed
log "Starting OpenClaw"
start_stack
log "Done"
