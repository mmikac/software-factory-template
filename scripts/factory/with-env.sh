#!/usr/bin/env bash
# Run a command with the tracker credentials from .env exported.
#   scripts/factory/with-env.sh claude          (what `make claude` does)
# Only the keys listed below are exported, never the whole .env. Values already
# set in the environment win (e.g. the devcontainer passes LINEAR_API_KEY in).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

keys=(LINEAR_API_KEY JIRA_API_TOKEN JIRA_EMAIL)
# Worktrees have no .env of their own: fall back to the main checkout's.
envfile=.env
if [[ ! -f "$envfile" ]]; then
  main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
  envfile="$main/.env"
fi

if [[ -f "$envfile" ]]; then
  for k in "${keys[@]}"; do
    if [[ -z "${!k:-}" ]]; then
      line="$(grep -E "^${k}=" "$envfile" | tail -1 || true)"
      if [[ -n "$line" ]]; then
        v="${line#*=}"; v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
        export "$k=$v"
      fi
    fi
  done
fi

tracker="$(sed -n 's/^tracker:[[:space:]]*\([a-z]*\).*/\1/p' factory.config.yaml 2>/dev/null | head -1)"
if [[ "${tracker:-linear}" == "linear" && -z "${LINEAR_API_KEY:-}" ]]; then
  echo "warning: LINEAR_API_KEY is not set (.env or environment); the Linear MCP server will fail to connect." >&2
fi

exec "$@"
