---
name: opensearch
description: OpenSearch usage in a project repo - index mappings as code, aliases and zero-downtime reindexing, query patterns, and test fixtures. Use when a ticket adds search, indexes data, or changes a mapping.
---

# OpenSearch

Interim skill, to be replaced by the vendored official `opensearch-project/opensearch-agent-skills` (`docs/factory/SPEC.md` section 7).

## Mappings as code
- Each index has a mapping file in the owning module, with explicit `mappings.properties` and `dynamic: "strict"`.
- `keyword` for ids, filters and sorting; `text` (+ `keyword` subfield if needed) for full text; `date`; `scaled_float` for money.
- Version the physical index (`<index>_v<N>`) and read/write through an alias `<index>`.

## Reindexing (mapping change)
1. Create `<index>_v<N+1>` with the new mapping.
2. `_reindex` from v<N>, or rebuild from the source of truth.
3. Move the alias atomically (`_aliases` with remove + add).
4. Delete the old index in a later change.
A field type can't change in place. Treat a reindex like a destructive migration in the plan.

## Indexing and queries
- The database is the source of truth. Index on write, idempotently (document id = row id). Bulk API for batches; check `errors` in the response.
- `bool` with `filter` for exact matches, `must`/`should` for relevance. Paginate with `search_after`, not large `from`.
- Never pass user input as raw query DSL or `query_string`; use `match`, `multi_match`, `simple_query_string`.

## Tests
Integration tests use a uniquely named index per run, load small fixtures with `refresh: true`, and delete the index afterwards.

Docs: https://docs.opensearch.org
