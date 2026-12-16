---
name: valkey
description: Valkey (Redis-compatible) usage - key naming, TTLs, cache-aside and invalidation, queues/streams, and integration testing against the worktree's Valkey. Use when adding caching, rate limits, locks, or background queues.
---

# Valkey

Valkey 8 runs in each worktree's compose project. URL: `VALKEY_URL` (`make env`). It is Redis-protocol compatible: use `ioredis` (or BullMQ for job queues) when the first feature needs it; add the dependency in that ticket.

## Key naming
`<app>:<domain>:<entity>:<id>[:<facet>]`, lowercase, colon-separated, e.g. `api:notes:note:9f1c...`, `api:ratelimit:ip:1.2.3.4`. Put the prefix in one constant per module. Never use user input unescaped in a key.

## TTLs
- Every cache key has a TTL (`SET key value EX <seconds>`). No TTL needs a written reason.
- Pick TTLs from how stale data may be, and add jitter (±10%) for hot keys to avoid stampedes.

## Cache-aside + invalidation
- Read: get -> miss -> load from Postgres -> set with TTL.
- Write: write Postgres first, then `DEL` the affected keys (don't update cache in place).
- Invalidate from the service that owns the data; list the keys a write touches next to the write.
- Cache values are JSON with a version field when the shape may change.

## Queues
- Simple work queues: BullMQ (on top of Valkey). Jobs must be idempotent; include a job id derived from the business key to dedupe.
- Event fan-out: Valkey Streams with consumer groups; acknowledge after processing.

## Locks / rate limits
- Locks: `SET key token NX PX <ms>`; release only if the token matches (Lua script). Never hold a lock across a network call without a timeout.
- Rate limits: `INCR` + `EXPIRE` on first increment, or a sliding window with sorted sets.

## Tests
- Unit: mock the client behind a small wrapper service.
- Integration (`*.int-spec.ts`): connect to `VALKEY_URL`, use a unique key prefix per test run, and delete only those keys afterwards (`SCAN` + `DEL`). Never `FLUSHALL`.
