#!/usr/bin/env bash
# make wt T=<TICKET-ID>
# Creates a git worktree of this repo for one ticket, on its own branch.
# Branches from origin/main (override with WT_BASE=<ref>).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$here/lib.sh"

id="${1:-}"
validate_id "$id"
id_slug="$(slug "$id")"
root="$(wt_root)"
path="$root/$(printf '%s' "$id" | tr '[:lower:]' '[:upper:]')"
prefix="${WT_BRANCH_PREFIX:-$(cd "$(main_root)" && node scripts/factory/config.ts get git.branches.feature 2>/dev/null || echo feature/)}"
branch="${prefix}${id_slug}"

if [[ -e "$path" ]]; then
  echo "Worktree already exists: $path"
  exit 0
fi

cd "$(main_root)"
git fetch --quiet origin main 2>/dev/null || true
base="${WT_BASE:-origin/main}"
git rev-parse --verify --quiet "$base" >/dev/null || base="main"

mkdir -p "$root"
if git show-ref --verify --quiet "refs/heads/$branch"; then
  git worktree add "$path" "$branch"
else
  git worktree add -b "$branch" "$path" "$base"
fi

mkdir -p "$path/.factory"
printf '# Written by make wt: the ticket this worktree is for (read by the hooks).\nWT_ID=%s\n' "$id" > "$path/.factory/worktree.env"

echo "Installing dependencies in the worktree..."
(cd "$path" && pnpm install --frozen-lockfile --prefer-offline >/dev/null)

cat <<MSG

Worktree ready
  ticket   $id
  path     $path
  branch   $branch

Next: cd "$path"
MSG
