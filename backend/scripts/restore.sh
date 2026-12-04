#!/usr/bin/env bash
# Skyline Air — PostgreSQL restore (Phase 9).
#
# Usage:
#   TARGET_DATABASE_URL=postgresql://user:pass@host:5432/skyline_restore_test \
#     ./scripts/restore.sh backups/skyline-YYYYMMDD-HHMMSS.dump
#
# Restores a dump produced by scripts/backup.sh into the target
# database. The target database must already exist and should be
# EMPTY (or disposable): pg_restore runs with --clean --if-exists so
# re-restoring over a previous test restore works. NEVER point this
# at production to "test" a restore — use a scratch database.
set -euo pipefail

DUMP="${1:?usage: restore.sh <dump-file>}"
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL must be set (a scratch database)}"

pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname="$TARGET_DATABASE_URL" "$DUMP"
echo "Restore complete into $TARGET_DATABASE_URL"
