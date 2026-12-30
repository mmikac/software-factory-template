---
name: pci-dss
description: PCI DSS v4.0.1 rules for code that handles payment card data - keep card data out of scope with a processor's tokenisation, never store sensitive authentication data, mask PANs, no card data in logs, secure payment pages and their scripts. Use when a project has pci-dss in its compliance list and a ticket touches payments.
---

# PCI DSS v4.0.1 (when `pci-dss` is in the project's `compliance`)

**Account data** = cardholder data (PAN, cardholder name, expiry, service code) + **sensitive authentication data** (full track data, CVV/CVC, PIN/PIN block).

## First rule: stay out of scope
Card data should never reach our servers. Use the payment processor's hosted fields, payment page or SDK and keep only its tokens and the last 4 digits. Any change that would make our code receive, store or forward a PAN or CVV is a **finding for a human**, not something to implement.

## Check in the diff
| Requirement | What to verify |
|---|---|
| 3.3 | Sensitive authentication data (CVV, track data, PIN) is never stored after authorisation, in any table, cache, queue, log or file. |
| 3.4 | A displayed PAN is masked (at most the first 6 and last 4 digits); only roles with a business need see more. |
| 3.5 | A stored PAN (should not happen; see above) is unreadable: tokenised, truncated or strongly encrypted. |
| 4.2 | Card data in transit only over strong TLS; certificates are validated. |
| 6.2.4 | Payment code is reviewed against injection, access control and the other OWASP areas (`owasp-secure-coding`). |
| 6.3.3 | No new dependency with a known critical or high advisory (`make security`). |
| 6.4.3 | Scripts on payment pages are inventoried, authorised and integrity-checked (SRI or CSP); a new third-party script there is a finding. |
| 7, 8 | Access to payment functions and data is role-based and least-privilege; no shared accounts. |
| 10.2 | Actions on payment data and admin actions are logged (who, what, when, result); logs contain no PAN or sensitive authentication data. |

## Evidence (compliance agent)
Card data touched (none / token only / other: finding); masking; logs checked for PAN and CVV; payment-page scripts changed (yes/no); `make security` result.

Source: https://www.pcisecuritystandards.org/document_library/
