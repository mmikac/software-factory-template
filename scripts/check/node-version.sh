#!/usr/bin/env bash
# Fails fast when Node is too old: the hub runs its TypeScript directly (type stripping), pinned to Node 24.9+ (.nvmrc).
set -euo pipefail
required="24.9.0"
current="$(node -p 'process.versions.node' 2>/dev/null || echo 0)"
if [[ "$(printf '%s\n%s\n' "$required" "$current" | sort -V | head -1)" != "$required" ]]; then
  echo "error: Node $required+ required, found $current at $(command -v node || echo 'nowhere')." >&2
  echo "       Use the devcontainer, or install Node 24 (see .nvmrc) and put it first in PATH." >&2
  exit 1
fi
