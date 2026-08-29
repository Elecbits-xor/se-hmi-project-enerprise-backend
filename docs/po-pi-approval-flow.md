# PO → PI Approval Flow (architecture)

The commercial handshake that sits **between** "customer accepted a vendor's quote" and
"customer pays". A two-party, asynchronous state machine: the customer issues a **Purchase Order
(PO)** to the accepted vendor, the vendor **accepts** it and issues a **Proforma Invoice (PI)**,
and the customer **accepts** the PI. Only then is checkout allowed.

> **Why it exists.** Checkout is currently gated on `accepted_org_selection_id` (the customer
> picked an offer) — a one-sided signal. The PO/PI exchange is the *mutual* commitment: "I will
> buy at this price" answered by "I will supply at this price". Its terminal state
> (`pi_accepted`) becomes the real checkout gate.

---

## 1. Scope of this build

- **Kinds:** `pcb_fabrication` and `pcb_assembly` only — the two with the single-accepted-vendor
  model (`<kind>_quotes.accepted_org_selection_id`). Component-sourcing (per-line offers, no single
  accepted vendor) is **deferred**.
- **Pure state machine.** The agreement row holds status + who/when per transition + optional notes
  + optional uploaded-document references. It does **not** snapshot amounts/lines or generate
  PO/PI numbers — those are read live from the accepted offer (§4.1).
- **Auto-generated content.** Nobody hand-types a PO or PI. Both are *derived* from the accepted
  offer: issuing a PO/PI is a one-action state transition; the rendered document is a live view
  over the accepted offer + the agreement's metadata.

Deferred: generated PO/PI numbers, PDF rendering, amount snapshots, negotiation/counter-offer,
component-sourcing, PO/PI response-expiry, auto-cancel on relationship revoke.

---

## 2. The flow (final)

```
customer accepts a vendor's quote        (<kind>_quotes.accepted_org_selection_id set; offer accept-locked)
  → customer ISSUES PO                   (po_pi_agreements: po_issued)   ── the offer can no longer be un-selected
      → vendor ACCEPTS PO                (po_accepted)
      → vendor REJECTS PO                (po_rejected)  ── RELEASES the acceptance → back to compare-list
        → vendor ISSUES PI               (pi_issued)
            → customer ACCEPTS PI        (pi_accepted)  ── offer LOCKED, no other offer selectable → checkout allowed
            → customer REJECTS PI        (pi_rejected)  ── RELEASES the acceptance → back to compare-list
  → customer CANCELS PO (escape hatch)   (cancelled)    ── DEFERRED (not in this build) — see §11
```

The rules, stated plainly:

1. **A PO needs a selected offer.** The customer can issue a PO only when the project has an
   accepted offer (`accepted_org_selection_id` set).
2. **Issuing a PO locks the selection.** Once a PO exists (any non-terminal state), the customer
   **cannot un-select / switch** the offer (`409 PO_PI_ACTIVE`); the selection frees up only once
   the agreement goes terminal (a reject), after which the customer re-selects.
3. **An accepted quote is frozen for the vendor.** The vendor cannot edit or un-forward the offer
   while it's accepted — the existing accept-lock (`isOfferAccepted` / `isSelectionAccepted`) does
   this. So the live PO/PI render can't drift.
4. **Vendor rejects the PO → the agreement goes terminal** (`po_rejected`, with a required
   reason). It does NOT auto-clear the accepted offer; instead, because the agreement is now
   terminal, the **un-select lock lifts** — the customer is free to un-select and pick another
   vendor, or re-issue a fresh PO to the same vendor (which resets the terminal row).
5. **Vendor accepts the PO → issues the PI** (auto-generated from the same offer).
6. **Customer rejects the PI → the agreement goes terminal** (`pi_rejected`, with a reason) — same
   as #4: the lock lifts and the customer re-selects. A price change is a re-select, not an
   in-place PO/PI edit.
7. **Customer accepts the PI → the deal is set.** Only NOW does the vendor's RFQ recipient become
   `accepted` (the one place that status is set). The offer stays locked (no other offer
   selectable while this non-terminal agreement stands) and **payment (checkout) can start**.

> **Recipient `accepted` is set only at `pi_accepted`.** Selecting an offer keeps the vendor at
> `submitted`; the whole handshake completing is what marks it `accepted`. That's why a reject has
> nothing to "release" — the vendor was never `accepted`, and the offer selection is just left in
> place for the customer to change once the lock lifts.
8. **Escape hatch (DEFERRED — not in this build):** a customer **cancel-PO** that releases the
   offer while unpaid, for the rare case a vendor never responds or the deal stalls after
   `pi_accepted`. Left out of this build — such cases are resolved out-of-band (call/chat) for now,
   and a platform/admin release can cover a genuinely stuck project until this lands. Kept in the
   design so it slots in cleanly later (§11).

---

## 3. Data model

One new table, anchored on the shared `projects` supertype (like `rfq_recipients`), **kind-agnostic**
— it does not reference the offer.

```
po_pi_agreements
  id                       uuid pk
  project_id               uuid   -- the shared projects.id (the subject)
  customer_org_id          uuid   -- the CUSTOMER org (buyer), denormalized for tenant scope
  vendor_org_id            uuid  -> organizations   -- the accepted vendor (seller)

  status                   po_pi_status
                             -- po_issued | po_accepted | pi_issued | pi_accepted   (progression)
                             -- | po_rejected | pi_rejected | cancelled             (terminal; unlock re-select)

  -- Rejection reasons. REQUIRED when rejecting (null otherwise): the vendor's reason on a PO
  -- reject, the customer's reason on a PI reject. No amounts / offer id here — the accepted offer
  -- is read LIVE from the project's quote sheet (§4.1), so nothing is copied or can drift.
  po_rejection_note        text   -- vendor's reason, set on reject PO (required then)
  pi_rejection_note        text   -- customer's reason, set on reject PI (required then)
  -- Optional uploaded-document S3 KEYS (customer's PO pdf / vendor's PI pdf). We store the S3 object
  -- key directly (text), not a documents row. Nullable — the flow works without any file.
  po_document_key          text   -- customer-uploaded PO document (S3 key)
  pi_document_key          text   -- vendor-uploaded PI document (S3 key)

  -- Actor + timestamp per transition (the audit trail of the handshake).
  issued_by_membership_id       uuid  -> memberships (set null)   -- customer who issued the PO
  po_responded_by_membership_id uuid  -> memberships (set null)   -- vendor who accepted/rejected the PO
  pi_issued_by_membership_id    uuid  -> memberships (set null)   -- vendor who issued the PI
  pi_responded_by_membership_id uuid  -> memberships (set null)   -- customer who accepted/rejected the PI
  po_issued_at, po_responded_at, pi_issued_at, pi_responded_at   timestamptz

  created_at, updated_at   timestamptz

  -- Composite FK (project_id, customer_org_id) -> projects(id, org_id)  [cascade]
  --   tenant unfalsifiable (the customer column maps to projects.org_id — names differ, fine).
  -- unique(project_id, vendor_org_id)   -- one agreement per project-vendor pair
  -- index(vendor_org_id)  -- the vendor's "POs sent to me" inbox
  -- index(project_id)
```

**Why no offer id (and why that's better for multiple kinds).** The project already knows its
accepted offer (`<kind>_quotes.accepted_org_selection_id → selection → offer`). Storing it here
would be a polymorphic FK — one nullable column per kind + a check constraint, changed every time a
new kind lands. Instead the agreement is `(project_id, vendor_org_id)` and the offer is resolved
live; a new kind needs **zero** change here, and the accept-lock keeps the live read stable.

**One ACTIVE agreement per project**, enforced in the service: a PO may only be issued to the
*currently accepted* vendor, and there can't already be a non-terminal agreement for the project.
`unique(project_id, vendor_org_id)` lets a terminal (rejected/cancelled) row for the same vendor be
reset and re-issued rather than duplicated. A project can hold **several** rows over its life
(vendor A `po_rejected`, then vendor B `pi_accepted`), but only **one non-terminal** at a time.

Enum: `PO_PI_STATUSES` in shared constants → `po_pi_status` pgEnum (same pattern as
`rfq_recipient_status`).

---

## 4. State machine

```
                 customer issues PO           (requires accepted offer; locks un-select)
        (none) ───────────────────────▶ po_issued
                                          │  │
                          vendor accepts  │  │  vendor rejects ─▶ po_rejected  (terminal)
                                          ▼  │
                                   po_accepted│  (a terminal agreement UNLOCKS un-select:
                                          │   │   the customer re-selects / re-issues a PO)
                        vendor issues PI  │   │
                                          ▼   │
                                     pi_issued │
                                       │   │   │
                     customer accepts  │   │   └ customer rejects ─▶ pi_rejected  (terminal)
                                       ▼
                                pi_accepted   (vendor recipient → accepted; offer locked; no other selectable)
                                       │
                             checkout allowed
                                       │
                          (still unpaid) customer cancels PO ─▶ cancelled   (DEFERRED — §11)
```

Terminal states: `po_rejected`, `pi_rejected`, `cancelled`. They do NOT clear the accepted offer —
the offer selection is left as-is, but a terminal agreement lifts the un-select lock so the
customer can change it. `po_accepted`, `pi_issued`, `pi_accepted` are progression states. (The
vendor's RFQ recipient becomes `accepted` only at `pi_accepted` — see §4.2.)

**Transition table** (actor · precondition · effect):

| Transition | Actor | From | To | Precondition / effect |
|---|---|---|---|---|
| Issue PO | customer owner | (none) / terminal row for the pair | `po_issued` | project has an accepted offer to THIS vendor; no other non-terminal agreement on the project. A terminal row for the pair is reset (responder/PI fields cleared, fresh `po_issued_at`). **Locks un-select.** |
| Accept PO | vendor owner | `po_issued` | `po_accepted` | relationship active |
| Reject PO | vendor owner | `po_issued` | `po_rejected` | relationship active. **`po_rejection_note` required.** Terminal — does NOT clear the accepted offer; the un-select lock lifts so the customer re-selects |
| Issue PI | vendor owner | `po_accepted` | `pi_issued` | relationship active |
| Accept PI | customer owner | `pi_issued` | `pi_accepted` | the project's accepted offer is still this vendor's (defended). **Marks the vendor's RFQ recipient `accepted`, enables checkout; offer stays locked** |
| Reject PI | customer owner | `pi_issued` | `pi_rejected` | **`pi_rejection_note` required.** Terminal — same as reject PO: lock lifts, customer re-selects |
| ~~Cancel PO~~ | customer owner | any non-terminal, while unpaid | `cancelled` | **DEFERRED — not in this build (§11).** Would release the offer as an escape hatch. `cancelled` is therefore never written in this build. |

Every transition is a single UPDATE guarded by a **status precondition in the WHERE clause**
(optimistic concurrency): two owners acting at once → the loser matches 0 rows → `409 PO_PI_STALE`.
The `acceptPi` transition additionally flips the vendor's RFQ recipient to `accepted` in the same
transaction (the one place that status is set). No transition clears `accepted_org_selection_id` —
the selection is left in place and simply becomes changeable once the agreement is terminal.

### 4.1 The accept-lock is the linchpin

A PO can only exist when an offer is accepted, and an accepted offer is **frozen**: `isOfferAccepted`
already returns `403` on any edit to an accepted offer — owners included — and `isSelectionAccepted`
blocks un-forward/switch of the forwarded selection. Two consequences the design leans on:

- **Live render is safe.** The PO/PI "document" is fetched live from the accepted offer every time
  (no snapshot). Because the offer can't change while accepted, the live read is effectively a
  frozen snapshot — a vendor cannot revise the quote out from under a PO. **Caveat:** a *terminal*
  agreement can outlive its acceptance (the customer moved to another vendor), so the render only
  attaches the live quote when the currently-accepted offer's vendor still matches the agreement's
  vendor; otherwise `quote` is `null`.
- **Changing price means re-selecting.** A price change requires the agreement to first go terminal
  (a reject) so the un-select lock lifts; the customer then un-selects and re-selects.

### 4.2 Un-select is locked while a PO is live; recipient `accepted` only at `pi_accepted`

The customer un-accept endpoint (`setAcceptedQuote(selectionId: null | otherId)`) **refuses** while
a NON-TERMINAL agreement exists for the project → `409 PO_PI_ACTIVE`. Once the agreement is terminal
(a reject), the lock lifts and the customer un-selects / re-selects freely. This is what makes "once
the customer sent the PO they can't change the quote" true.

A reject does **not** clear `accepted_org_selection_id` — there is nothing to "release", because the
vendor's RFQ recipient is marked `accepted` **only at `pi_accepted`** (the one place that status is
set, inside the `acceptPi` transaction). Selecting an offer, and every PO/PI state up to
`pi_accepted`, leaves the recipient at `submitted`. So a reject simply moves the agreement to a
terminal state and lets the customer re-select; nothing about the recipient/selection needs
unwinding.

---

## 5. Auto-generation from the accepted offer

Issuing a PO or PI is **not** a form. When the customer issues the PO, the service:

1. reads the project's accepted selection (`accepted_org_selection_id → selection → offer`),
2. records `vendor_org_id` = the selection's quoting org (no offer id is stored),
3. sets `status = po_issued`.

The PO "document" is rendered **live** at read time from the project's currently-accepted offer
(its `costBreakdown`, `totalAmount`, `currency`, the project spec) plus the agreement metadata.
Nothing is copied onto the agreement, so nothing can drift — safe because the accepted offer is
accept-locked (§4.1). The PI is the same offer confirmed by the vendor; issuing it is a state
transition, its content the same live view. Resolving the offer dispatches on the project's kind
(fab vs assembly), reusing each feature's `findAcceptedOffer`.

---

## 6. APIs

**Customer** (`/customer/orgs/:orgId/...`, owner-only for mutations, any member reads):
- `GET  /po` — **paginated list of ALL the customer's PO/PI agreements** across projects
  (filter by `status`, `search`; `limit`/`offset`; each row carries the project summary + status).
  Mirrors the RFQ list shape.
- `POST /projects/:projectId/po` — issue the PO (auto-generated from the accepted offer). 201.
- `GET  /projects/:projectId/po` — the current agreement (status + rendered PO/PI).
- `POST /projects/:projectId/po/pi-response` — accept or reject the PI
  (`{ action: accept|reject, rejectionNote? }` — `rejectionNote` **required** when `action=reject`).
- ~~`POST /projects/:projectId/po/cancel`~~ — cancel-PO. **DEFERRED (§11).**

**Vendor** (`/vendor/orgs/:orgId/...`, owner-only for mutations, any member reads):
- `GET  /po` — **paginated inbox: ALL POs issued to this vendor** across projects (filter by
  `status`, `search`; `limit`/`offset`). The vendor's list endpoint; mirrors the RFQ inbox.
- `GET  /po/projects/:projectId` — one agreement's detail (gated to its vendor).
- `POST /po/projects/:projectId/po-response` — accept or reject the PO
  (`{ action, rejectionNote? }` — `rejectionNote` **required** when `action=reject`).
- `POST /po/projects/:projectId/pi` — issue the PI (`{ documentKey? }`).

Both list endpoints (`GET /po` on each side) are the **paginated PO/PI listing** — one per portal,
scoped to the caller (customer's own agreements / POs sent to this vendor). All vendor routes reuse
the **RFQ gate** (`resolveInvitedVendor` — shared with this vendor + active relationship).

---

## 7. Authorization & gating

- **Customer** — issue PO / respond to PI / cancel PO are **owner-only** (a company commitment).
  Reading is any member.
- **Vendor** — accept/reject PO / issue PI are **owner-only**. Reading (inbox) is any member.
- **Cross-org gate** — the vendor must be an RFQ recipient of the project AND the customer↔vendor
  relationship active (`resolveInvitedVendor`).
- **Un-accept lock** — customer `setAcceptedQuote` refuses while a non-terminal agreement exists
  (§4.2, `409 PO_PI_ACTIVE`).
- **Checkout gate change** — the fab/assembly checkout contributors currently throw
  `CHECKOUT_NO_ACCEPTED_QUOTE`. This becomes: require an agreement in `pi_accepted` for the project,
  else `409 CHECKOUT_PI_NOT_ACCEPTED`. (`pi_accepted` implies an accepted offer, so the old check is
  subsumed.)

---

## 8. Edge cases

| # | Case | Handling |
|---|---|---|
| 1 | **Customer tries to un-select / switch the quote while a PO is live** | Blocked — `409 PO_PI_ACTIVE`. The selection frees up only once the agreement goes terminal (a reject); cancel-PO is deferred (§4.2). |
| 2 | **Vendor rejects the PO** | `po_rejected` (terminal, reason required). The offer selection is left in place, but the agreement being terminal lifts the un-select lock, so the customer un-selects and re-selects (vendor revises + re-forwards), then re-issues a fresh PO. No auto-release. |
| 3 | **Customer rejects the PI** | `pi_rejected` (terminal, reason required) — same as #2: lock lifts, customer re-selects. |
| 4 | **Customer cancels the PO** (escape hatch) | **DEFERRED (§11)** — not in this build. Would be `cancelled` + release the offer, on any non-terminal state while unpaid. For now a stuck deal is handled out-of-band (call/chat) or a platform/admin release. |
| 5 | **Vendor changes the quote while a PO is live** | Impossible — offer accept-locked (`isOfferAccepted → 403`, owners included) as long as it's accepted, and a PO requires an accepted offer. |
| 6 | **Vendor un-forwards / switches the forwarded offer while accepted** | Impossible — `isSelectionAccepted` blocks it (existing accept-lock). |
| 7 | **Issue PO to a non-accepted vendor** | `409 PO_PI_NOT_ACCEPTED_VENDOR` — the PO can only go to the currently-accepted vendor. |
| 8 | **Issue PO with no accepted quote** | `409 PO_PI_NO_ACCEPTED_QUOTE`. |
| 9 | **Duplicate PO issue** (a non-terminal agreement already exists for the project) | `409 PO_PI_ALREADY_ACTIVE`. |
| 10 | **Respond to a PO/PI not awaiting you** (wrong `from` state) | Precondition WHERE matches 0 rows → `409 PO_PI_STALE`. |
| 11 | **Two owners act concurrently** | Status-precondition WHERE (optimistic lock) → the loser matches 0 rows → `409 PO_PI_STALE`; `acceptPi` runs in a transaction so the status flip + recipient `accepted` commit together. |
| 12b | **Terminal agreement's live quote goes stale** | A rejected agreement can outlive its acceptance (customer moved to another vendor). The render only attaches the live quote when the currently-accepted offer's vendor still matches the agreement's vendor; otherwise `quote` is `null`. |
| 12 | **Accept the PI after the accepted offer changed** | Defended: on PI-accept re-check the project's accepted selection is still this vendor's, else `409 PO_PI_OFFER_CHANGED`. (Can't normally happen — un-select is locked — but verified since render is live.) |
| 13 | **Un-select AFTER `pi_accepted`, before payment** | Blocked as a bare un-accept (#1). Backing out relies on cancel-PO (#4), which is **DEFERRED** — so in this build there is no self-serve back-out once `pi_accepted`; it's out-of-band / platform-admin until cancel-PO lands. |
| 14 | **Order expires / is cancelled after `pi_accepted`** | Unpaid orders expire (3 days) → no active order, agreement stays `pi_accepted` → **re-checkout reuses the same agreement**. (A feature: the commitment survives an abandoned payment.) |
| 15 | **`po_pi` mutation after an active order exists** | Blocked — `409 PROJECT_ALREADY_ORDERED`. Cancel-PO is likewise refused once money is in motion. |
| 16 | **PO/PI document key** | `po_document_key` / `pi_document_key` are S3 object keys (text), uploaded via the normal upload pipeline; the caller passes the key it got back. Validate the key belongs to the caller's own upload namespace (customer for PO, vendor for PI) before storing. |
| 17 | **Project edited after acceptance** | Projects are create-only today, so the live render is stable. If a project-edit endpoint lands, it must be **blocked once an offer is accepted / a PO exists** (the PO/PI render includes the spec). Noted for when edit is built. |
| 18 | **Relationship revoked mid-flow** | The VENDOR's transitions fail `resolveInvitedVendor` → `403 RFQ_ACCESS_REVOKED`, so the vendor can no longer act. The CUSTOMER side is not relationship-gated (the customer owns the relationship), so a customer could still accept a PI on a vendor it just revoked — self-inflicted and harmless (they're committing to buy). Auto-cancel on revoke is deferred. |
| 19 | **Relationship re-added after revoke** | The agreement wasn't auto-cancelled, so the flow resumes once the vendor is active again. Acceptable; noted. |
| 20 | **Project deleted** | `ON DELETE cascade` via the composite FK. |
| 21 | **Vendor with no vendor face / unverified** | Unreachable — RFQ eligibility already required active + verified before the vendor could be accepted. |
| 22 | **Elecbits (auto-forwarded API quote)** | Uniform — elecbits is the accepted vendor like any other: customer issues PO to elecbits, and a human on elecbits' side accepts the PO + issues the PI. NOT auto-accepted — the PO/PI is a binding commitment (§11). |
| 23 | **PO/PI never responded (ghosting)** | No timeout in v1 — the customer's cancel-PO (#4) is the escape; most cases resolve out-of-band (call/chat). Response-expiry is deferred. |
| 24 | **Double-click a transition** | Second click hits the wrong `from` state → `409 PO_PI_STALE`. (Could later treat "already in target state" as idempotent success for nicer UX.) |

---

## 9. Checkout integration

Replace the interim gate in `fab.checkout.ts` / `assembly.checkout.ts`:

```
before:  accepted offer exists?      → else 409 CHECKOUT_NO_ACCEPTED_QUOTE
after:   agreement is pi_accepted?   → else 409 CHECKOUT_PI_NOT_ACCEPTED
```

The amount still comes from the accepted offer (already fetched for rendering); wiring the real
total (vs the current dummy) stays a separate change.

---

## 10. Build order

1. `PO_PI_STATUSES` const + `po_pi_status` enum + `po_pi_agreements` schema + migration.
2. Shared `po-pi` module: repo (transitions with status-precondition WHERE; `acceptPi` also flips
   the RFQ recipient to `accepted` in-tx), service (state machine + gates + auto-generation), dto,
   schema.
3. Customer routes (paginated `GET /po` list · issue PO · get · PI-response) + vendor routes
   (paginated `GET /po` inbox · get · PO-response · issue PI) + docs. (Cancel-PO deferred.)
4. **Lock un-select while active:** make `setAcceptedQuote` (fab + assembly) refuse when a
   non-terminal agreement exists (`409 PO_PI_ACTIVE`).
5. Swap the checkout gate to `pi_accepted`.

---

## 11. Deferred

- **Cancel-PO escape hatch** — a customer action that releases the offer (→ `cancelled`) on any
  non-terminal state while unpaid, for a ghosting vendor / stalled deal. The `cancelled` enum value
  and the schema are kept so this slots in without a migration; until then a stuck deal is handled
  out-of-band or by a platform/admin release. **(This is the only flow deliberately left out of an
  otherwise-complete build.)**
- Generated PO/PI numbers + PDF documents, amount/line snapshots, counter-offer/negotiation,
  component-sourcing support, PO/PI response-expiry, auto-cancel on relationship revoke, and
  locking project edits once accepted (when a project-edit endpoint exists).

> **elecbits is NOT auto-accepted.** The PO/PI is the binding commercial commitment, so even for
> elecbits' machine-generated quote a human on elecbits' side deliberately accepts the PO and
> issues the PI — elecbits is treated like any other vendor here.
