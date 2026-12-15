#!/usr/bin/env bash
# make hasura-check
# Applies hasura/migrations + hasura/metadata to this worktree's Hasura, then
# fails if metadata is inconsistent or any migration is still pending.
# The Makefile decides whether to run it (only when hasura/ changed, or ALL=1).
set -euo pipefail

: "${HASURA_ADMIN_SECRET:?HASURA_ADMIN_SECRET not set (run via make)}"
compose=(docker compose)
cli=("${compose[@]}" exec -T hasura hasura-cli --project /hasura-project
  --endpoint http://localhost:8080 --admin-secret "$HASURA_ADMIN_SECRET" --skip-update-check)

echo "hasura-check: applying migrations"
"${cli[@]}" migrate apply --all-databases
echo "hasura-check: applying metadata"
"${cli[@]}" metadata apply
echo "hasura-check: checking metadata consistency"
"${cli[@]}" metadata inconsistency status

echo "hasura-check: checking for pending migrations"
status="$("${cli[@]}" migrate status --database-name default 2>&1)"
echo "$status"
if grep -q "Not Present" <<<"$status"; then
  echo "hasura-check: FAILED, migrations are pending or missing from the repo" >&2
  exit 1
fi
echo "hasura-check: OK"
