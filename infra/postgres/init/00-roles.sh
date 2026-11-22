#!/bin/bash
# Creates the non-superuser runtime role used by api/worker.
# Runs once on an empty Postgres data volume, as POSTGRES_USER (the owner).
# Cloud deployments create this role out-of-band with a secret-manager password.
set -euo pipefail

APP_PASSWORD="${RMS_APP_PASSWORD:-rms_app_dev}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$APP_PASSWORD" <<'EOSQL'
SELECT format(
  'CREATE ROLE rms_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
  :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app')
\gexec

GRANT CONNECT ON DATABASE :"DBNAME" TO rms_app;
GRANT USAGE ON SCHEMA public TO rms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO rms_app;
EOSQL
