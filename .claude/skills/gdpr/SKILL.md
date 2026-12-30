---
name: gdpr
description: GDPR checks for code that collects, stores, shows, exports, shares or deletes personal data - data minimisation, lawful basis, data subject rights (access, erasure, portability), retention, privacy by design, transfers, logging. Use when a project has gdpr in its compliance list and a ticket touches personal data.
---

# GDPR (when `gdpr` is in the project's `compliance`)

Personal data is any information about an identifiable person: names, emails, phone numbers, addresses, IPs, device and cookie IDs, location, user-generated content, and anything linked to a user ID. **Special categories** (Art. 9: health, biometrics, religion, ethnicity, sexual orientation, political opinions, trade union membership, genetic data) need explicit legal grounds; treat any of them as a question for a human.

## Questions the advisor asks when a ticket touches personal data
- Which fields are personal data, and is any of them a special category?
- What is the purpose and the lawful basis (consent, contract, legal obligation, legitimate interest)? If consent: where is it recorded?
- How long is it kept, and what deletes it?
- Does it leave the EU/EEA (new vendor, region, SDK, analytics)? Is there a processing agreement?
- Is this a new kind of processing that may need a DPIA (Art. 35: large-scale special categories, systematic monitoring, profiling)?

## Check in the diff
| Article | What to verify |
|---|---|
| Art. 5(1)(c) minimisation | Only the fields the purpose needs are collected, stored, returned by APIs and indexed in search. No "just in case" columns; GraphQL/Hasura permissions don't expose personal columns to roles that don't need them. |
| Art. 5(1)(e) storage limitation | New personal data has a retention rule (TTL, scheduled delete, or the documented reason it is kept). Caches (Valkey) and search indexes (OpenSearch) holding personal data expire or are cleaned up with the source. |
| Art. 15 / 20 access and portability | New personal data is included in the user's data export, if the repo has one. |
| Art. 16 / 17 rectification and erasure | Deleting or anonymising a user also covers the new table, column, cache key, search document, object storage file and backups policy. Foreign keys don't block erasure. |
| Art. 25 privacy by design and default | Defaults are the most private option (opt-in, not opt-out). Pseudonymise where the purpose allows. |
| Art. 32 security | Access restricted by role; encryption in transit; encryption at rest for special categories; personal data not written to logs, error messages, analytics events or URLs. |
| Art. 44+ transfers | New third-party calls, SDKs or regions that send personal data outside the EU/EEA are flagged for a human. |

## Evidence (compliance agent)
Personal-data fields touched (with data class); retention rule; erasure and export covered (yes/no/n/a); logs checked; transfers (none / flagged). Anything that needs a legal decision is a finding for a human, not a pass.

Source: https://eur-lex.europa.eu/eli/reg/2016/679/oj
