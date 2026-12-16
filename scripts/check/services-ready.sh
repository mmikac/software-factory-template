#!/usr/bin/env bash
# Inside the hard sandbox (devcontainer) agents can't start services. This checks
# that this worktree's services, started on the host with `make up`, answer.
set -uo pipefail
host="${SERVICES_HOST:-localhost}"
missing=()
port_open() { (exec 3<>"/dev/tcp/$host/$1") 2>/dev/null; }
port_open "$POSTGRES_PORT"   || missing+=("postgres:$POSTGRES_PORT")
port_open "$VALKEY_PORT"     || missing+=("valkey:$VALKEY_PORT")
port_open "$OPENSEARCH_PORT" || missing+=("opensearch:$OPENSEARCH_PORT")
curl -fsS -o /dev/null --max-time 3 "$HASURA_URL/healthz" 2>/dev/null || missing+=("hasura:$HASURA_PORT")
if (( ${#missing[@]} )); then
  echo "services not reachable on $host: ${missing[*]}" >&2
  echo "Start them on the host (outside the sandbox): cd \"$(pwd)\" && make up" >&2
  exit 1
fi
