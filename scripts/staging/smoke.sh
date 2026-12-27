#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${MLMVPN_STAGING_ENV_FILE:-$HOME/.config/mlmvpn/staging.env}"
export MLMVPN_STAGING_ENV_FILE="$ENV_FILE"
COMPOSE_FILE="$ROOT/docker/compose.staging.yml"
STATE_DIR="$ROOT/tmp/staging"
CA_FILE="$STATE_DIR/caddy-root.crt"

cd "$ROOT"
mkdir -p "$STATE_DIR"

for _ in $(seq 1 40); do
  if docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T caddy \
      cat /data/caddy/pki/authorities/local/root.crt > "$CA_FILE" 2>/dev/null && [[ -s "$CA_FILE" ]]; then
    break
  fi
  sleep 1
done
if [[ ! -s "$CA_FILE" ]]; then
  echo "Caddy root CA was not available" >&2
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" logs caddy >&2
  exit 1
fi

for _ in $(seq 1 40); do
  if curl --fail --silent --show-error --max-time 3 \
      --cacert "$CA_FILE" --resolve localhost:8443:127.0.0.1 \
      https://localhost:8443/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

HEALTH="$(curl --fail --silent --show-error --max-time 5 \
  --cacert "$CA_FILE" --resolve localhost:8443:127.0.0.1 \
  https://localhost:8443/health)"
ECHO="$(curl --fail --silent --show-error --max-time 5 \
  --cacert "$CA_FILE" --resolve localhost:8443:127.0.0.1 \
  -H 'content-type: application/json' \
  -d '{"message":"local-staging"}' \
  https://localhost:8443/echo)"

printf 'health: %s\n' "$HEALTH"
printf 'echo: %s\n' "$ECHO"
