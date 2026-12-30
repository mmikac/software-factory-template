---
name: soc2-iso27001
description: SOC 2 (Trust Services Criteria) and ISO/IEC 27001:2022 Annex A controls that a code change has to support - change management, secure development, access control, logging, configuration, and the audit evidence each PR must carry. Use when a project has soc2-iso27001 in its compliance list.
---

# SOC 2 / ISO 27001 (when `soc2-iso27001` is in the project's `compliance`)

Both are certified on **evidence that controls ran**, not on the code alone. The factory's job is to make every change produce that evidence and not weaken a control.

## Controls a change touches
| Control | SOC 2 | ISO 27001:2022 | What to verify |
|---|---|---|---|
| Change management | CC8.1 | A.8.32 | The change traces to an approved ticket and plan; reviewed by someone other than the author; tested; merged by a human; rollback is possible (reversible migration, feature flag or revert). |
| Secure development | CC8.1 | A.8.25, A.8.28 | Secure-coding baseline (`owasp-secure-coding`) applied; reviewer and compliance findings resolved or accepted by a human. |
| Security testing | CC7.1 | A.8.29 | Tests cover each acceptance criterion, including access-denied paths; `make security` ran. |
| Logical access | CC6.1–CC6.3 | A.5.15, A.8.3, A.8.5 | New roles, permissions, API keys and service accounts are least-privilege and listed in the PR. No shared or hard-coded credentials. |
| Logging and monitoring | CC7.2 | A.8.15, A.8.16 | Security-relevant actions (login, permission changes, data export, admin actions) are logged with who, what and when, and without secrets. Logs aren't disabled or reduced without a reason. |
| Configuration | CC6.6, CC7.1 | A.8.9 | Infra and config changes are code, reviewed, and keep secure defaults. |
| Cryptography and keys | CC6.1, CC6.7 | A.8.24 | Keys and secrets come from the secret manager; nothing new in code or CI variables without a reason. |
| Vendors | CC9.2 | A.5.19–A.5.22 | A new external service or SaaS dependency is flagged for a human (vendor review). |

## Evidence (every PR, compliance agent)
- Ticket link and approved plan (who approved, when).
- Test results and test-case mapping; `make security` result.
- Reviewer verdict and compliance findings, with how each was resolved.
- Access or permission changes; new vendors; rollback path.
- The human merge is the final approval: the author (the factory) never merges.

Sources: AICPA Trust Services Criteria (2017, revised points of focus 2022); ISO/IEC 27001:2022 Annex A.
