#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${MLMVPN_STAGING_ENV_FILE:-$HOME/.config/mlmvpn/staging.env}"

if [[ -f "$ENV_FILE" ]]; then
  echo "Refusing to overwrite $ENV_FILE" >&2
  echo "Remove it deliberately or use the existing file." >&2
  exit 1
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to generate local staging secrets" >&2
  exit 1
fi

umask 077
mkdir -p "$(dirname "$ENV_FILE")"
POSTGRES_PASSWORD="$(openssl rand -hex 24)"
AUTH_SECRET="$(openssl rand -hex 32)"
cat > "$ENV_FILE" <<EOF
# Local M0-10 staging secrets. Generated on the owner's machine; never commit.
# This is a local staging store, not the production secret manager.
NODE_ENV=production
HOST=0.0.0.0
PORT=3000
API_BASE_URL=https://localhost:8443

POSTGRES_USER=mlmvpn
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
POSTGRES_DB=mlmvpn
DATABASE_URL=postgresql://mlmvpn:$POSTGRES_PASSWORD@postgres:5432/mlmvpn
VALKEY_URL=redis://valkey:6379

AUTH_SECRET=$AUTH_SECRET

# M1 local staging: auth/OIDC placeholders keep the API bootable; live Telegram
# and Resend credentials remain M0-06B. Local magic-link mail is written to the
# maildata volume as .eml files (never outbox, never logs).
AUTH_TRUSTED_ORIGINS=https://localhost:8443
TELEGRAM_OIDC_CLIENT_ID=local-staging-placeholder
TELEGRAM_OIDC_CLIENT_SECRET=local-staging-placeholder
TELEGRAM_OIDC_ISSUER=https://oauth.telegram.org
MAIL_TRANSPORT=file
MAIL_FILE_DIRECTORY=/app/mail
MAIL_FROM=no-reply@mlmvpn.local
RESEND_API_KEY=
EOF
chmod 600 "$ENV_FILE"
echo "Created $ENV_FILE (owner-only, outside the repository)."
