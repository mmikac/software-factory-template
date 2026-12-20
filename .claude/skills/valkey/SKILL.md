---
name: valkey
description: Valkey (Redis-compatible) usage in a project repo - key naming, TTLs, cache-aside and invalidation, locks, rate limits, queues and streams. Use when a ticket adds caching, rate limits, locks or background queues.
---

# Valkey

Interim skill, to be replaced by the vendored official `valkey-io/valkey-skills` (`docs/factory/SPEC.md` section 7).

## Key naming
`<app>:<domain>:<entity>:<id>[:<facet>]`, lowercase, colon-separated (`api:notes:note:9f1c...`). One prefix constant per module. Never put unescaped user input in a key.

## TTLs
Every cache key has a TTL (`SET key value EX <seconds>`); no TTL needs a written reason. Add ±10% jitter on hot keys to avoid stampedes.

## Cache-aside and invalidation
- Read: get → miss → load from the database → set with TTL.
- Write: write the database first, then `DEL` the affected keys.
- Invalidate from the service that owns the data. Version cached JSON when its shape may change.

## Queues, locks, rate limits
- Work queues (e.g. BullMQ): idempotent jobs with a job id from the business key.
- Event fan-out: Streams with consumer groups; acknowledge after processing.
- Locks: `SET key token NX PX <ms>`, release only if the token matches (Lua). Never hold a lock across a network call without a timeout.
- Rate limits: `INCR` + `EXPIRE`, or a sliding window with sorted sets.

## Tests
Unit: mock the client behind a small wrapper. Integration: a unique key prefix per run, delete only those keys (`SCAN` + `DEL`), never `FLUSHALL`.

Docs: https://valkey.io/docs/
