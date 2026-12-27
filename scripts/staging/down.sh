#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${MLMVPN_STAGING_ENV_FILE:-$HOME/.config/mlmvpn/staging.env}"
export MLMVPN_STAGING_ENV_FILE="$ENV_FILE"
COMPOSE_FILE="$ROOT/docker/compose.staging.yml"

cd "$ROOT"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE. Run scripts/staging/init-env.sh first." >&2
  exit 1
fi

if [[ "${1:-}" == "--volumes" ]]; then
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" down --volumes --remove-orphans
else
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" down --remove-orphans
fi
