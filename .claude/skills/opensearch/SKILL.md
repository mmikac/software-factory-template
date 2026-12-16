---
name: opensearch
description: OpenSearch usage - index mappings as code, aliases and zero-downtime reindexing, query patterns, and fixtures for integration tests against the worktree's OpenSearch. Use when adding search, indexing data, or changing a mapping.
---

# OpenSearch

OpenSearch 3 (single node, security plugin disabled for local dev) runs in each worktree's compose project. URL: `OPENSEARCH_URL` (`make env`). Use `@opensearch-project/opensearch` when the first feature needs it; add the dependency in that ticket.

## Mappings as code
- Each index has a mapping file in the owning module, e.g. `apps/api/src/app/<feature>/search/<index>.mapping.ts`, with explicit `mappings.properties` and `dynamic: "strict"`.
- `keyword` for ids/filters/sorting, `text` (+ `keyword` subfield if needed) for full text, `date`, `scaled_float` for money.
- Version the physical index: `<index>_v<N>`; the app reads/writes through an alias `<index>`.

## Reindexing (mapping change)
1. Create `<index>_v<N+1>` with the new mapping.
2. `_reindex` from v<N> (or rebuild from Postgres, the source of truth).
3. Atomically move the alias (`_aliases` with remove + add).
4. Delete the old index in a later change.
Changing a field type in place is impossible; always go through a new version. Treat this like a destructive migration in the plan.

## Indexing
- Postgres is the source of truth. Index on write from the service (or via a Hasura event trigger to `/api/events/...`), and make it idempotent (document id = row id).
- Bulk API for batches; check `errors` in the bulk response.

## Queries
- Use `bool` with `filter` for exact matches (cached, no scoring) and `must`/`should` for relevance.
- Always paginate (`search_after` for deep pages, not large `from`).
- Never pass user input as a raw query DSL or `query_string`; use `match`/`multi_match`/`simple_query_string`.

## Tests
- Integration (`*.int-spec.ts`): create a uniquely named index per run (`test_<feature>_<random>`), load fixtures with `refresh: true`, delete the index in `afterAll`.
- Keep fixtures small and next to the test (`__fixtures__/`).
