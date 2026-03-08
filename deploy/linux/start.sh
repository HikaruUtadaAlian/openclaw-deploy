#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT_DIR/deploy/linux/.env"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE"
  echo "Copy deploy/linux/.env.example to deploy/linux/.env first."
  exit 1
fi

mkdir -p "$ROOT_DIR/deploy/linux/runtime/config" "$ROOT_DIR/deploy/linux/runtime/workspace"

cd "$ROOT_DIR"
docker compose --env-file "$ENV_FILE" -f docker-compose.yml up -d
docker compose --env-file "$ENV_FILE" -f docker-compose.yml ps
