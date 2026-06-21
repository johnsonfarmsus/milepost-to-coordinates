#!/usr/bin/env bash
# Prepare the SQLite database for production: ensure the directory exists,
# apply migrations, and seed if the Route table is empty.
set -euo pipefail

cd "$(dirname "$0")/.."

: "${DATABASE_URL:=file:./prisma/prod.db}"
export DATABASE_URL

# Resolve the on-disk path from the DATABASE_URL (only handles file: URLs).
# IMPORTANT: Prisma resolves relative `file:` URLs relative to the schema
# file location (prisma/), NOT the project root. We mirror that so the
# sqlite3 idempotency check below queries the same file Prisma seeds.
if [[ "$DATABASE_URL" == file:* ]]; then
  raw="${DATABASE_URL#file:}"
  if [[ "$raw" = /* ]]; then
    db_path="$raw"
  else
    db_path="prisma/$raw"
  fi
  db_dir="$(dirname "$db_path")"
  mkdir -p "$db_dir"
  echo "[prod-setup] DB path: $db_path"
fi

echo "[prod-setup] Applying migrations..."
npx prisma migrate deploy

# Seed only if the Route table is empty. Fall back to seeding if the count
# query fails (e.g. fresh DB where the introspection path differs).
should_seed=1
if [[ "$DATABASE_URL" == file:* ]] && command -v sqlite3 >/dev/null 2>&1; then
  count="$(sqlite3 "$db_path" 'SELECT COUNT(*) FROM Route;' 2>/dev/null || echo "")"
  if [[ -n "$count" && "$count" -gt 0 ]]; then
    should_seed=0
    echo "[prod-setup] Route table already has $count rows; skipping seed."
  fi
fi

if [[ "$should_seed" -eq 1 ]]; then
  echo "[prod-setup] Seeding database..."
  npx tsx prisma/seed.ts
fi

echo "[prod-setup] Done."
