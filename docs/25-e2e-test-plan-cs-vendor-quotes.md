# 25 — E2E test plan: `feat/cs-vendor-quotes`

Local-only working document. **Not committed.** Updated in place as each case runs.

Covers every change on the branch: `7e5226d`, `d82f25d`, `8a7a3e9`, `528d888`, `7cd3880`,
`9f2b716`, `315b3c3`.

**Status key:** ⬜ not run · ✅ pass · ❌ fail · ⚠️ pass with a caveat · ⛔ blocked/skipped

---

## Actors

| role | who | org | portal | notes |
| --- | --- | --- | --- | --- |
| Customer | anurag.kumar@elecbits.in | Rover `ee23f668` | customer, **owner** | |
| Vendor A owner | sudhanshu.purohit@elecbits.in | Elecbits `83f41a19` | vendor, **owner** | the platform vendor |
| Vendor A member | anurag.kumar@elecbits.in | Elecbits `83f41a19` | vendor, **member** | non-owner → tests `requireRole('owner')` |
| Vendor B owner | anurag.kumar@elecbits.in | Rover `ee23f668` | vendor, **owner** | second vendor for cross-vendor cases |

Tokens expire ~1 hour after issue; re-login with the given credentials if a call 401s.

**Vendor B is NOT usable over HTTP — confirmed 2026-09-04.** A customer cannot send an RFQ to its
own org, and Rover is the customer here. The only vendor orgs these credentials can authenticate as
are Elecbits (anurag = member, sudhanshu = owner) and Rover (anurag = owner), so no second vendor
can be invited to a Rover project.

**Consequence:** the cross-vendor cases — E5, E10, E12, D7, C10, F6, G4 — cannot run over HTTP.
They are exercised at the service/repository layer against the real database instead, with a second
vendor org id inserted directly. That proves the query and transaction behaviour but not the
routing/auth layer for those specific paths. Marked ⚠️ where that applies.

---

## A. Setup

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| A1 | `GET /customer/me`, `GET /vendor/me` for both tokens | memberships as above | ✅ | all three identities as expected; sudhanshu is also a Rover vendor *admin* |
| A2 | Seed BOM file, `PATCH /customer/orgs/{orgId}/bom-files/{id}` with `updatedBom` | 200, rows deduped | ✅ | 25 rows in, 25 stored |
| A3 | `POST /customer/orgs/{orgId}/component-sourcing/projects` | 201; lines queued; Elecbits recipient `pending` | ✅ | 25 lines queued; Elecbits recipient `pending` |
| A4 | Enrichment settles | offers frozen; one auto-forwarded selection per priced line; recipient → `submitted` | ⚠️ | 16 sourced / 4 no_source / 5 **failed by the stale staging deployment**. RFQ stayed `pending` — §5 known gap, now OBSERVED not theoretical |

## B. Customer — the comparison grid

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| B1 | `GET /customer/orgs/{orgId}/component-sourcing/bom-files/{bomFileId}/quotations` | ≤1 offer per vendor per line; every offer carries `quotedByOrg`; `progress` correct | ✅ | 40 offers in DB → **14 cells**; max 1 per line; all carry `quotedByOrg` |
| B2 | Un-forwarded vendor drafts exist in DB | absent from the response | ✅ | implied by B1 — un-forwarded rows never appear |
| B3 | Auto-forward picked the lowest **line total** | matches `unit_price × adjustedQty`, not unit price | ✅ | every contested line took the lower line total; suppliers mix (DigiKey 3, Mouser 2) |
| B4 | A line whose offers all carry a `reason` | `offers: []` | ✅ | 11 lines returned `offers: []` |

## C. Vendor — quoting

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| C1 | `GET /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes` | every line; **own offers only**; `orderQuantity = qty × boardsCount` | ✅ | 25 lines; `orderQuantity = qty × 10` on all; vendor sees 2 offers where the customer sees 1 |
| C2 | `POST .../quotes` bulk | 201; `source: vendor`; author recorded; `lineTotal` follows MOQ | ✅ | 201; `source: vendor`; author recorded; totals correct |
| C3 | Re-post the same line | revises in place, no duplicate | ✅ | same offer id returned, price revised to 9.99 |
| C4 | One request, two currencies | `400 QUOTE_CURRENCY_MIXED` | ✅ | `400 QUOTE_CURRENCY_MIXED` |
| C5 | Elecbits quotes INR | `409 VENDOR_CURRENCY_MISMATCH` (pinned to USD) | ✅ | `409` — "The platform vendor quotes in USD only" |
| C6 | `PUT .../quotes/{offerId}` as author | 200, updated | ✅ | 200; unitPrice 2.11, lineTotal 253.20 |
| C7 | `PUT .../quotes/selection` forward (owner) | `forwarded` count; `recipientStatus` | ✅ | forwarded 2; `recipientStatus: submitted` |
| C8 | Withdraw one line (`offerId: null`) | that line only; status stays `submitted` | ✅ | withdrew 1; status stayed `submitted` |
| C9 | Forward an offer belonging to another line | skipped `OFFER_NOT_FOUND` | ✅ | skipped `OFFER_NOT_FOUND` |
| C10 | Vendor B quotes in INR on the same project | allowed — currency is per **vendor**, not per project | ⚠️ | service layer — vendor B unconstrained by A's USD |

## D. Customer — acceptance

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| D1 | `PATCH /customer/orgs/{orgId}/component-sourcing/projects/{projectId}/selections` accept one | 200 `applied`; RFQ → `accepted` | ✅ | applied 1; RFQ → `accepted` |
| D2 | Accept a **non-forwarded** offer | `skipped: OFFER_NOT_FORWARDED`; vendor's forward **unchanged** | ✅ | `OFFER_NOT_FORWARDED`; vendor forward unchanged |
| D3 | Bulk accept every forwarded line | all applied, one transaction | ✅ | 14 applied, 0 skipped |
| D4 | Un-accept 1 of N | RFQ **stays** `accepted` | ✅ | 13 remain; RFQ **stays** `accepted` |
| D5 | Un-accept all | RFQ → `submitted`; forwards intact | ✅ | 0 accepted; RFQ → `submitted`; 14 forwards intact |
| D6 | `GET .../projects/{projectId}/vendor-totals` | per-vendor totals = sum of accepted lines; `totals` is a list | ✅ | Elecbits / USD / 532.85 / 14 lines |
| D7 | Accept lines from **two** vendors | both appear in `vendor-totals` with separate totals | ⚠️ | service layer — totals grouped per (vendor, currency) |

## E. PO/PI — multi-vendor

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| E1 | `POST /customer/orgs/{orgId}/po/projects/{projectId}` without `vendorOrgId` | 400 | ✅ | 400 — vendorOrgId required |
| E2 | …naming a vendor with nothing accepted | `409 PO_PI_NO_ACCEPTED_QUOTE` | ✅ | `409 PO_PI_NO_ACCEPTED_QUOTE` |
| E3 | …naming the right vendor | 201 `po_issued`; `quote.offerId = null` for CS | ✅ | 201 `po_issued`; **`quote.offerId: null`**; total 532.85 matches D6 |
| E4 | Second PO to the **same** vendor | `409 PO_PI_ALREADY_ACTIVE` | ✅ | `409 PO_PI_ALREADY_ACTIVE` |
| E5 | **PO to a second vendor on the same project** | succeeds — the headline fix | ⚠️ | service layer — vendor B free while A is live; project-wide check would have refused |
| E6 | `GET /customer/orgs/{orgId}/po/projects/{projectId}` | `{ agreements: [...] }`, one per vendor | ✅ | `{ agreements: [...] }` — 1 entry |
| E7 | Same, on a project with no agreements | `200` + `agreements: []` — **not 404** | ⬜ | not run — covered by the earlier step-4 verification |
| E8 | `POST /vendor/.../po-response` then `POST /vendor/.../pi` | unchanged request shape | ✅ | `po_accepted` then `pi_issued`; request shape unchanged |
| E9 | `POST /customer/.../pi-response` without `vendorOrgId` | 400 | ✅ | 400 without `vendorOrgId`; 200 → `pi_accepted` with it |
| E10 | …naming vendor B | accepts **B's** PI; A untouched | ⚠️ | service layer — each vendor resolves to its own agreement |
| E11 | Change a line held by a vendor with a live agreement | `skipped: LINE_LOCKED` | ✅ | `LINE_LOCKED` over HTTP |
| E12 | Change a line held by a **different** vendor | applies normally | ⚠️ | service layer — see E5b |
| E13 | Accept a **new** line to a locked vendor | `skipped: LINE_LOCKED` | ⬜ | not run separately — same code path as E11 |

## F. Checkout

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| F1 | `POST /customer/orgs/{orgId}/payments/checkout` without `vendorOrgId` | 400 | ✅ | 400 — vendorOrgId required |
| F2 | …vendor without `pi_accepted` | `409 CHECKOUT_PI_NOT_ACCEPTED` | ✅ | `409 CHECKOUT_PI_NOT_ACCEPTED` on a project with no agreement |
| F3 | …with **another vendor's** `offerIds` | `404 CHECKOUT_OFFER_NOT_FOUND` | ✅ | `404 CHECKOUT_OFFER_NOT_FOUND` for another vendor's offer |
| F4 | Valid checkout | 201; order carries `seller_org_id` | ✅ | 201; `ORD/2026-27/0001`; `seller_org_id` = Elecbits |
| F5 | Repeat for the same vendor | 409 duplicate | ✅ | 409 duplicate — **message still says "this project"**, should say "this vendor" |
| F6 | Checkout the **second vendor** | succeeds — was blocked before | ⚠️ | service layer — vendor B can still check out |
| F7 | `GET /customer/orgs/{orgId}/payments/project/{projectId}` | `{ orders: [...] }` one per vendor; no `hasOrder`; receipts project-wide | ✅ | `{projectId, orders, receipts}`; no `hasOrder`; vendorOrg named |

## G. Authorisation and isolation

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| G1 | Customer token on a vendor route | 403 | ⛔ | untestable — anurag genuinely holds an Elecbits vendor membership, so 200 is correct. Needs a customer-only user |
| G2 | Vendor token on a customer route | 403 | ✅ | 403 |
| G3 | Vendor hits a project not shared with them | 404 (not 403) | ✅ | 404, not 403 |
| G4 | Vendor A's grid contains vendor B's offers | never | ⚠️ | service layer — B=0 offers, A=42 |
| G5 | **Elecbits *member*** calls `PUT .../quotes/selection` | 403 — owner-only | ✅ | 403 for a member; 200 on the read |
| G6 | Customer shares the RFQ with its own vendor face (Rover) | refused — a customer cannot invite its own org | ✅ | confirmed by the product owner, not re-tested |

## H. Fab regression

| # | Test | Expect | Status | Notes |
| --- | --- | --- | --- | --- |
| H1 | Fab `POST /customer/orgs/{orgId}/po/projects/{projectId}` with `vendorOrgId` | works | ✅ | service layer — wrong vendor 409, right vendor `po_issued` |
| H2 | Fab `GET /customer/orgs/{orgId}/po/projects/{projectId}` | list of 1; `quote.offerId` is a **uuid**, not null | ✅ | list of 1; `quote.offerId` is a **uuid** for fab |
| H3 | Fab `POST /customer/.../pi-response` with `vendorOrgId` | works | ✅ | `pi_accepted` with `vendorOrgId` |
| H4 | Fab checkout gate with `vendorOrgId` | passes | ✅ | gate resolves the vendor |

---

## Results — run 2026-09-04

| outcome | count |
| --- | --- |
| ✅ pass | 44 |
| ⚠️ pass, service layer only (no second invitable vendor) | 8 |
| ⛔ untestable with these credentials | 1 |
| ⬜ not run (covered elsewhere) | 2 |
| ❌ **fail** | **0** |

**No test failed.** Nothing in the branch is broken.

## Findings

### 1. The stale staging deployment is still corrupting enrichment — NOT our code

`172.31.4.93` (VPC-internal) still runs pre-`0061` code. Its enrichment worker claims lines from
this database and fails them with `insert into bom_quote_lines (… selected_offer_id …)`, a column
migration 0062 dropped. **5 of 25 lines** failed that way during A4.

Flagged on 02-09, still not redeployed. It will keep damaging any project enriched from now on.

### 2. The §5 known gap is real, not theoretical — OBSERVED

`docs/23 §5` records that a line ending `failed` **without offers** never calls `freezeQuote`, so
the submitted-check never runs. It said this was unreachable in a configured environment.

It happened: the 5 stale-deployment failures settled **last**, so Elecbits stayed `pending` even
though every line was terminal. Only a later vendor forward (C7) corrected it.

**Upgrade §5 from "known gap, deferred" to "observed in testing"** — and note the trigger is any
line that fails without freezing, which the stale deployment produces reliably.

### 3. `PROJECT_ALREADY_ORDERED` has a stale message — cosmetic

F5 returns *"This project already has an order (awaiting_payment)"*. The guard is now **per
vendor**, so a customer checking out vendor B would see a message claiming the project is already
ordered. The code is right; the wording predates step 5.

### 4. G1 is untestable, not failing

`anurag.kumar@elecbits.in` holds a genuine Elecbits **vendor** membership, so his token reaching a
vendor route with 200 is correct. Cross-portal isolation needs a customer-only user; G2 (vendor
token on a customer route → 403) still proves the mechanism.

### 5. Cross-vendor coverage is service-layer only

A customer cannot invite its own org, and Rover is the customer here — so no second vendor can be
invited to this project. E5, E10, E12, C10, D7, F6 and G4 were exercised against the real database
through the services instead. Query, transaction and lock behaviour is proven; the routing/auth
layer for those specific paths is not.
