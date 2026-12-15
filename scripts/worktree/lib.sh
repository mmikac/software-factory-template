#!/usr/bin/env bash
# Shared helpers for the worktree scripts. Source, don't execute.
set -euo pipefail

# Lowercase, keep [a-z0-9-], collapse the rest into '-'.
slug() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//'
}

# Root of the main checkout (shared by all worktrees), and its slug.
main_root() {
  local common
  common="$(git rev-parse --path-format=absolute --git-common-dir)"
  dirname "$common"
}
repo_slug() { slug "$(basename "$(main_root)")"; }

# Default parent directory for worktrees: a sibling of the main checkout, so
# worktrees never sit inside another checkout's Nx/Jest/ESLint scope.
wt_root() { printf '%s' "${WT_ROOT:-$(dirname "$(main_root)")/$(basename "$(main_root)").worktrees}"; }

validate_id() {
  if [[ ! "${1:-}" =~ ^[A-Za-z][A-Za-z0-9]*-[0-9]+$ ]]; then
    echo "error: T must be a ticket id like ENG-123 (got '${1:-}')" >&2
    exit 2
  fi
}

# Port offset derived from the ticket id: 10..4000 in steps of 10, so every
# service keeps its usual last digit (5432 -> 5442, 5452, ...).
offset_for() {
  local sum
  sum="$(printf '%s' "$(slug "$1")" | cksum | cut -d' ' -f1)"
  echo $(( (sum % 400 + 1) * 10 ))
}
