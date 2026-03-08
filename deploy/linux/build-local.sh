#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE_NAME="${1:-openclaw:local}"

cd "$ROOT_DIR"
docker build -t "$IMAGE_NAME" .
echo "Built image: $IMAGE_NAME"
