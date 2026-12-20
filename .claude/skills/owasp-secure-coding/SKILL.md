---
name: owasp-secure-coding
description: Secure-coding baseline every factory ticket is checked against (OWASP Top 10 2025 and ASVS 5.0 areas) - access control, injection, secrets, crypto, input validation, error handling, logging, dependencies. Use when planning, writing or reviewing any change; the compliance agent always applies it.
---

# OWASP secure coding (always on)

Applies to every project. The project's other standards (`compliance:` in `project.yaml`) add to it. Deeper reviews: `sentry-security-review`, `find-bugs`, `sharp-edges`, `differential-review`, `gha-security-review` (for CI workflows).

## Check every change for
| Area | What to verify in the diff |
|---|---|
| **Access control** | Every new endpoint, resolver, Hasura permission or job checks who the caller is and what they may touch (object level, not just "logged in"). Deny by default. No IDs from the client trusted for ownership. Hasura: no new `admin`-like role, row filters on every select/update/delete permission. |
| **Injection** | SQL only through parameters or the query builder; no string-built SQL, shell commands, file paths, regexes or OpenSearch queries from user input. Output encoded for its context (HTML, headers, logs). |
| **Input validation** | Every external input (body, query, params, headers, webhooks, queue messages, files) validated by a schema/DTO with types, lengths and ranges; unknown fields rejected. File uploads: type, size and name checked; stored outside the web root or in object storage with presigned URLs. |
| **Authentication and sessions** | No custom crypto or token formats. Passwords hashed with argon2id/bcrypt/scrypt; tokens short-lived; comparisons timing-safe. Rate limits on login, reset and other abuse-prone endpoints. |
| **Secrets** | None in code, config, tests, fixtures or logs. Read from the environment or a secret manager. `make security` scans the diff. |
| **Cryptography** | TLS for every outbound call; no disabled certificate checks. Standard libraries, current algorithms (AES-GCM, SHA-256+, Ed25519/ECDSA P-256); random values from a CSPRNG. Sensitive data encrypted at rest where the data class requires it. |
| **Security misconfiguration** | Safe defaults: CORS allowlist (no `*` with credentials), security headers, debug and introspection off in production, least-privilege IAM, bucket policies private by default. |
| **Supply chain** | New dependencies are named in the plan, maintained and licensed per policy; lockfile committed; no new advisories (`make security`). No `curl | sh`, no unpinned CI actions (`gha-security-review`). |
| **Errors and exceptional conditions** | Failures fail closed. No stack traces, driver errors or internal IDs in responses. Every error path tested. Timeouts and limits on external calls, queries and payloads. |
| **Logging and alerting** | Security events logged (auth failures, permission denials, admin actions) without secrets, tokens or personal data beyond what the data class allows. |
| **SSRF and outbound requests** | URLs from users are validated against an allowlist; no requests to internal addresses or cloud metadata. |

## In the plan (advisor)
Name the trust boundary each change crosses, the access rule for every new operation, and any new dependency with its reason.

## Evidence (compliance agent)
For each area that the diff touches: `pass`, `n/a` or a finding with file:line. Plus the `make security` result.

Sources: https://owasp.org/Top10/ and https://owasp.org/www-project-application-security-verification-standard/
