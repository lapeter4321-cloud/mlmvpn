#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${MLMVPN_STAGING_ENV_FILE:-$HOME/.config/mlmvpn/staging.env}"
export MLMVPN_STAGING_ENV_FILE="$ENV_FILE"
COMPOSE_FILE="$ROOT/docker/compose.staging.yml"
STATE_DIR="$ROOT/tmp/staging"

cd "$ROOT"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE. Run scripts/staging/init-env.sh first." >&2
  exit 1
fi
if [[ ! -f "$STATE_DIR/previous-image" ]]; then
  echo "No previous image recorded in $STATE_DIR/previous-image." >&2
  exit 1
fi

PREVIOUS="$(cat "$STATE_DIR/previous-image")"
CURRENT="$(cat "$STATE_DIR/current-image" 2>/dev/null || true)"
export MLMVPN_IMAGE="$PREVIOUS"
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d --wait --wait-timeout 240

if [[ -n "$CURRENT" ]]; then
  printf '%s\n' "$CURRENT" > "$STATE_DIR/previous-image"
fi
printf '%s\n' "$PREVIOUS" > "$STATE_DIR/current-image"

bash "$ROOT/scripts/staging/smoke.sh"
echo "Rolled back to $PREVIOUS"
