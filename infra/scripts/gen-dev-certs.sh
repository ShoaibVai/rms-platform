#!/usr/bin/env bash
# Dev TLS for the nginx container (nginx.conf requires the two files below).
# For production, mount real certificates into infra/certs/ instead.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
certs="$(cd "$here/.." && pwd)/certs"
mkdir -p "$certs"

if [[ -f "$certs/fullchain.pem" && -f "$certs/privkey.pem" ]]; then
  echo "certs already present in $certs"
  exit 0
fi

if command -v openssl >/dev/null 2>&1; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
    -keyout "$certs/privkey.pem" -out "$certs/fullchain.pem" \
    -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
elif command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$certs:/certs" alpine/openssl req -x509 -nodes -newkey rsa:2048 -days 365 \
    -keyout /certs/privkey.pem -out /certs/fullchain.pem \
    -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
else
  echo "need openssl or docker to generate dev certificates" >&2
  exit 1
fi

echo "wrote $certs/fullchain.pem and $certs/privkey.pem"
