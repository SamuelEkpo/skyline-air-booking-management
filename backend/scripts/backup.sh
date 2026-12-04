#!/usr/bin/env bash
# Skyline Air — PostgreSQL backup (Phase 9, spec §7/§14).
#
# Usage:
#   DATABASE_URL=postgresql://user:pass@host:5432/skyline  ./scripts/backup.sh [output-dir]
#
# Writes a compressed custom-format dump (pg_dump -Fc) named
# skyline-YYYYMMDD-HHMMSS.dump into the output dir (default ./backups).
# Restore with scripts/restore.sh. Schedule this from cron / your
# host's scheduler; a backup that has never been restored is not a
# backup — restore-test every dump format change (see
# docs/production-checklist.md, "Backup & restore").
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set (the database to back up)}"
OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$OUT_DIR/skyline-$STAMP.dump"

pg_dump --format=custom --no-owner --no-privileges --file="$OUT" "$DATABASE_URL"
echo "Backup written: $OUT ($(du -h "$OUT" | cut -f1))"
pg_restore --list "$OUT" >/dev/null && echo "Archive integrity: OK (pg_restore --list)"
