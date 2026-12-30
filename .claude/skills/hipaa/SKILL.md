---
name: hipaa
description: HIPAA Security and Privacy Rule checks for code that handles protected health information (PHI) - minimum necessary, access control with unique users, audit controls, integrity, authentication, transmission security, encryption, and business associate agreements for vendors. Use when a project has hipaa in its compliance list and a ticket touches health data.
---

# HIPAA (when `hipaa` is in the project's `compliance`)

**PHI** is individually identifiable health information: anything about a person's health, care or payment for care, linked to one of the 18 HIPAA identifiers (name, address details smaller than a state, dates other than year, phone, email, SSN, medical record, health plan and account numbers, device IDs, IPs, URLs, biometrics, full-face photos, and any other unique ID).

## Questions the advisor asks when a ticket touches PHI
- Which fields are PHI, and which roles need them (minimum necessary)?
- Does PHI go to a new vendor, SDK, analytics tool or region? Is there a Business Associate Agreement?
- Can de-identified or aggregated data do the job instead?

## Check in the diff (Security Rule, 45 CFR 164.312, and Privacy Rule)
| Rule | What to verify |
|---|---|
| 164.502(b) minimum necessary | APIs, GraphQL/Hasura permissions, search indexes and exports return only the PHI the role needs. |
| 164.312(a)(1) access control | Every access is by a unique user identity, role-checked; emergency access is explicit and logged; sessions time out. |
| 164.312(a)(2)(iv), (e)(2)(ii) encryption | PHI encrypted at rest (database, object storage, backups, caches with PHI) and in transit (TLS everywhere, including internal calls). |
| 164.312(b) audit controls | Reads and writes of PHI are logged: who, which record, what action, when. Logs themselves hold no PHI beyond identifiers needed for the audit. |
| 164.312(c)(1) integrity | PHI can't be altered or deleted without authorisation and a trace (soft delete or history where the repo uses it). |
| 164.312(d) authentication | Users and services are authenticated before PHI access; no shared credentials. |
| 164.308(b) business associates | A new third party receiving PHI is a finding for a human (BAA needed). |
| Not in logs, URLs or errors | PHI never in log lines, URLs, query strings, error messages, analytics events or notifications. |

## Evidence (compliance agent)
PHI fields touched; roles with access; encryption at rest and in transit; audit logging covered; vendors (none / flagged); logs, URLs and errors checked.

Source: https://www.hhs.gov/hipaa/for-professionals/security/
