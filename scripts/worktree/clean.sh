#!/usr/bin/env bash
# make wt-clean T=<TICKET-ID> [FORCE=1]
# Stops and deletes the worktree's compose project (containers + volumes) and
# removes the worktree. The branch is kept: it may back an open PR.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$here/lib.sh"

id="${1:-}"
validate_id "$id"
path="$(wt_root)/$(printf '%s' "$id" | tr '[:lower:]' '[:upper:]')"

if [[ ! -d "$path" ]]; then
  echo "No worktree at $path"
  exit 0
fi

if [[ -z "${FORCE:-}" ]] && [[ -n "$(git -C "$path" status --porcelain)" ]]; then
  echo "error: $path has uncommitted changes. Commit/push them, or re-run with FORCE=1." >&2
  exit 1
fi

echo "Removing compose project for $id..."
make -C "$path" --no-print-directory nuke || echo "warning: could not stop services (is Docker running?)" >&2

cd "$(main_root)"
git worktree remove ${FORCE:+--force} "$path"
git worktree prune
echo "Removed worktree $path (branch kept)."
