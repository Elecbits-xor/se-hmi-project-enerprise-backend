# API changes for the frontend — component sourcing + PO/PI

Branch `feat/cs-vendor-quotes`. Live on staging once merged and redeployed.
Base URL `/api/v1`. Full request/response schemas are in Swagger at `/docs`.

> **Sections 1-3 are component sourcing. Section 4 affects FABRICATION and ASSEMBLY too** —
> two PO/PI changes that are not optional and will break existing calls. Please read it even if
> you are not touching component sourcing.

**What changed conceptually:** component sourcing now works like fabrication. Vendors quote a
customer's BOM line by line, a vendor owner **forwards** the prices the customer is allowed to see,
and the customer **accepts** per line. Elecbits is just a vendor whose DigiKey/Mouser prices are
forwarded automatically.

One consequence worth knowing up front: **the customer no longer picks DigiKey vs Mouser.** They
pick a vendor. Which distributor sits behind an Elecbits price is now Elecbits' internal decision.

---

## 0. Every endpoint this branch touches

Complete index. Anything not listed is unchanged.

### Customer

| # | Endpoint | Status | Change required | What to change |
| --- | --- | --- | --- | --- |
| 1 | `PATCH /customer/orgs/{orgId}/component-sourcing/lines/{lineId}/selected-offer` | **DELETED** → replaced by #2 | Yes | Stop calling. Move to the project-scoped bulk endpoint below |
| 2 | `PATCH /customer/orgs/{orgId}/component-sourcing/projects/{projectId}/selections` | **NEW** | Yes | Body `{ selections: [{ lineId, offerId \| null }] }`. Read `skipped[]` — a `200` no longer means every line applied |
| 3 | `GET /customer/orgs/{orgId}/component-sourcing/projects/{projectId}/vendor-totals` | **NEW** | Optional | Per-vendor accepted totals. Read before raising POs — one row per PO to raise |
| 4 | `GET /customer/orgs/{orgId}/component-sourcing/bom-files/{bomFileId}/quotations` | CHANGED | Yes | `offers[]` is forwarded-only (≈half as many cells) and gains `quotedByOrg`. Render one column per **vendor**, not per `source`. `isSelected` now means *accepted* |
| 5 | `POST /customer/orgs/{orgId}/po/projects/{projectId}` | CHANGED | Yes | Body gains required `vendorOrgId` |
| 6 | `GET /customer/orgs/{orgId}/po/projects/{projectId}` | CHANGED | Yes | Returns `{ agreements: [...] }`, not one agreement. No more `404` for "none raised" — use `agreements.length === 0` |
| 7 | `POST /customer/orgs/{orgId}/po/projects/{projectId}/pi-response` | CHANGED | Yes | Body gains required `vendorOrgId` — which vendor's PI is being accepted/rejected |
| 8 | `POST /customer/orgs/{orgId}/payments/checkout` | CHANGED | Yes | Body gains required `vendorOrgId`. Paying N vendors is N checkouts |
| 9 | `GET /customer/orgs/{orgId}/payments/project/{projectId}` | CHANGED | Yes | `{ orders: [...], receipts }`. `hasOrder` removed; `order`/`installments`/`payments` moved inside each entry |
| 10 | `GET /customer/orgs/{orgId}/po` | CHANGED | No | Response unchanged in shape; list items carry no quote |
| 11 | `POST /customer/orgs/{orgId}/component-sourcing/projects` | unchanged | No | — |
| 12 | `GET /customer/orgs/{orgId}/component-sourcing/projects/{id}` | unchanged | No | — |

### Vendor

| # | Endpoint | Status | Change required | What to change |
| --- | --- | --- | --- | --- |
| 13 | `GET /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes` | **NEW** | Yes | The quoting grid — every line with **this org's** offers only |
| 14 | `POST /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes` | **NEW** | Yes | Bulk price N lines. Upsert per member+line. One currency per vendor per project |
| 15 | `PUT /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/selection` | **NEW** | Yes | Bulk forward / withdraw — **owner only**. Nothing reaches the customer until this |
| 16 | `PUT /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/{offerId}` | **NEW** | Yes | Edit one offer — author or org owner |
| 17 | `GET /vendor/orgs/{orgId}/po/projects/{projectId}` | CHANGED | Maybe | `quote.offerId` can be `null` (component sourcing). Guard it if you use it |
| 18 | `POST /vendor/orgs/{orgId}/po/projects/{projectId}/pi` | CHANGED | Maybe | Same — `quote.offerId` nullable in the response |
| 19 | `POST /vendor/orgs/{orgId}/po/projects/{projectId}/po-response` | CHANGED | Maybe | Same — response only; **request unchanged** |
| 20 | `GET /vendor/orgs/{orgId}/po` | unchanged | No | List items carry no quote |

### Platform

| # | Endpoint | Status | Change required |
| --- | --- | --- | --- |
| 21 | `POST /platform/organizations/{orgId}/component-sourcing/projects` | unchanged | No |

**Summary:** 6 new endpoints, 1 deleted (replaced), 8 changed requiring frontend work, 5 changed
response-only, 3 untouched.

---

## 1. Customer side — BREAKING

### 1.1 The accept endpoint is replaced

```
REMOVED  PATCH /customer/orgs/{orgId}/component-sourcing/lines/{lineId}/selected-offer
NEW      PATCH /customer/orgs/{orgId}/component-sourcing/projects/{projectId}/selections
```

Project-scoped and bulk, because selecting a vendor applies across lines and must land in one
transaction — applied piecemeal it can leave a project sourced from two vendors.

**Request** — 1 to 500 entries. `offerId: null` un-accepts that line.

```json
{ "selections": [
    { "lineId": "uuid", "offerId": "uuid" },
    { "lineId": "uuid", "offerId": null }
] }
```

**Response `200`**

```json
{
  "applied": [{ "lineId": "uuid", "selectionId": "uuid" }],
  "skipped": [{ "lineId": "uuid", "reason": "OFFER_NOT_FORWARDED" }]
}
```

`skipped` does **not** fail the call — the other lines still apply. Surface it; don't treat a 200
as "everything landed". Reasons: `OFFER_NOT_FORWARDED`, `LINE_NOT_QUOTED`.

`skipped` reasons: `OFFER_NOT_FORWARDED`, `LINE_NOT_QUOTED`, `LINE_LOCKED`.

**`LINE_LOCKED` replaces the old `409 PROJECT_LOCKED`.** Previously one vendor's live purchase
order froze the whole project and the call failed. Now the lock is **per vendor**: lines belonging
to a vendor with a live order are skipped, and every other line still applies. A vendor is locked
in both directions — you cannot clear a line they hold, nor add a new line to them.

| code | status | meaning |
| --- | --- | --- |
| `NOT_FOUND` | 404 | project isn't this org's |

Single-line select is just an array of one.

### 1.2 Quotations is now the comparison grid

```
GET /customer/orgs/{orgId}/component-sourcing/bom-files/{bomFileId}/quotations
```

Same path and shape, **different contents**:

- **`offers[]` is filtered to forwarded offers only.** Previously you got one entry per provider
  (DigiKey *and* Mouser). Now you get **at most one per vendor per line**. Expect roughly half as
  many cells, and a line with no forwarded price returns `offers: []`.
- **Every offer gains `quotedByOrg`** — `{ id, name }`. This is the grid's column key: render one
  column per vendor, not per `source`.
- **`source`** (`digikey` / `mouser` / `vendor`) still says where the number came from. It is
  informational now, not the identity of the cell.
- **`isSelected`** now means *the customer accepted this*, not *manually picked*.

```jsonc
{ "id": "line-uuid", "rawMpn": "...", "quantity": 12,
  "offers": [
    { "id": "offer-uuid",
      "quotedByOrg": { "id": "uuid", "name": "Elecbits" },  // NEW
      "source": "mouser", "currency": "USD", "unitPrice": 0.007,
      "quantity": 120, "adjustedQty": 120, "isSelected": false }
] }
```

`progress` is unchanged — keep polling it while enrichment runs, and stop when
`pending + fetching === 0`.

---

## 2. Vendor side — NEW

All under `/vendor/orgs/{orgId}/component-sourcing`, where `{orgId}` is the **vendor's own** org.
`{projectId}` is the customer's project, from the RFQ inbox. Access is gated by the RFQ share — a
project not shared with you is a `404`, not a `403`.

| method | path | notes |
| --- | --- | --- |
| `GET` | `/projects/{projectId}/quotes` | the quoting grid |
| `POST` | `/projects/{projectId}/quotes` | bulk add/revise prices |
| `PUT` | `/projects/{projectId}/quotes/selection` | bulk forward / withdraw — **owner only** |
| `PUT` | `/projects/{projectId}/quotes/{offerId}` | edit one offer — author or owner |

### 2.1 `GET /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes` — the grid

Returns every BOM line with **only this org's** offers. Another vendor's prices are never included.

```jsonc
{ "projectId": "uuid", "lineCount": 103,
  "lines": [{
    "lineId": "uuid", "position": 0, "mpn": "STM32F103C8T6",
    "manufacturer": "ST", "description": "...", "designatorHint": "U1",
    "quantity": 1,            // per board, from the BOM
    "orderQuantity": 10,      // quantity x boardsCount — price against THIS
    "enrichmentStatus": "sourced",
    "forwardedOfferId": "uuid | null",
    "isAccepted": false,      // customer accepted OUR forward -> read-only line
    "myOffers": [{
      "id": "uuid", "source": "vendor",
      "quotedByMembership": { "id": "uuid", "name": "Anurag" },  // null for API offers
      "currency": "INR", "unitPrice": "2.11",
      "quantity": 20, "adjustedQty": 25,
      "lineTotal": "52.75",   // unitPrice x adjustedQty — display this, don't recompute
      "moq": 25, "stock": null, "leadTimeDays": 5,
      "reason": null,         // non-null = not a real price (out_of_stock / not_found)
      "isForwarded": true
    }]
  }] }
```

Notes: an offer with `reason` set is not a price — render the reason, don't let it be forwarded.
`adjustedQty` differs from `quantity` when MOQ exceeds the order, and `lineTotal` follows
`adjustedQty`.

### 2.2 `POST /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes` — bulk price

Upsert per (line, member): re-posting a line **revises** your own price rather than failing, so a
100-line revise is one call.

```json
{ "quotes": [
    { "lineId": "uuid", "unitPrice": 3.25, "currency": "INR",
      "leadTimeDays": 21, "moq": 25, "stock": 500, "packaging": "Cut Tape" }
] }
```

`unitPrice` and `currency` are required; the rest optional. **Do not send `quantity`** — the server
derives it from the line. Returns `201 { offers: [...], skipped: [...] }`; `skipped` reasons:
`ACCEPTED_LOCKED`, `LINE_NOT_FOUND`.

**One currency per vendor per project.** A vendor's quotes on a project must all use the same
currency — the customer compares one basket per vendor, and a PO is raised per vendor, so a vendor
mixing currencies has no honest total.

| code | status | meaning |
| --- | --- | --- |
| `QUOTE_CURRENCY_MIXED` | 400 | the quotes in this one request use more than one currency |
| `VENDOR_CURRENCY_MISMATCH` | 409 | the currency differs from this vendor's other quotes on the project |

Both apply to `PUT /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/{offerId}` too. Practical guidance:

- **Pick the currency once per project** and lock the selector after the first quote is saved.
- **To change it**, re-price *every* line the vendor has quoted in one `POST` — a partial re-price
  in a new currency is refused. The backend ignores the lines a request replaces, so a full
  re-price switches cleanly.
- **Elecbits is USD-only.** Its prices come from DigiKey and Mouser, which quote USD, so a
  hand-entered Elecbits offer in any other currency is a `409`.
- Two *different* vendors may use different currencies on the same project — that's fine, each
  gets its own PO and its own order.

### 2.3 `PUT /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/selection` — forward or withdraw

Forwarding is what submits the quote to the customer. Nothing you enter is visible to them until
this call. **Owner-only** — hide the action for non-owners.

```json
{ "forwards": [
    { "lineId": "uuid", "offerId": "uuid" },
    { "lineId": "uuid", "offerId": null }
] }
```

```json
{ "forwarded": 2, "withdrawn": 1, "skipped": [],
  "recipientStatus": "submitted",
  "selections": [{ "selectionId": "uuid", "lineId": "uuid", "offerId": "uuid" }] }
```

`offerId: null` withdraws **that line only**, not the whole quote. `recipientStatus` is what the
RFQ inbox will show: `submitted` while any line is still forwarded, `pending` once the last is
withdrawn. Send the whole set in one call — a partial forward reads to the customer as a complete
quote.

### 2.4 `PUT /vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/{offerId}` — edit one

Body is one offer without `lineId` (it's implied by the offer). Author or org owner only.
`409 OFFER_ACCEPTED` once the customer has accepted it.

---

## 3. Behaviour to build around

- **Nothing reaches the customer until it is forwarded.** A price a member types is a draft.
- **Accepted lines are frozen** for that vendor — no editing the offer, no withdrawing the forward.
  Use `isAccepted` on the line to disable the row.
- **A live PO freezes the whole project** for the customer (`PROJECT_LOCKED`).
- **Elecbits lines arrive pre-forwarded** — its DigiKey/Mouser prices are forwarded automatically,
  so its grid opens with `forwardedOfferId` already set on most lines.
- **`skipped[]` on both bulk endpoints is normal**, not an error path. Show which lines didn't take
  and why.

### 1.3 NEW `GET /customer/orgs/{orgId}/component-sourcing/projects/{projectId}/vendor-totals`

What each vendor's accepted lines come to — read this before raising POs, since a project sourced
from three vendors needs three POs and three checkouts.

```jsonc
{ "projectId": "…",
  "vendors": [
    { "vendorOrg": { "id": "…", "name": "Elecbits" },
      "lineCount": 6,
      "totals": [ { "currency": "USD", "total": "77.39" } ] }
  ] }
```

`totals` is an array because a vendor is held to one currency per project but the read does not
assume it — normally exactly one entry. `total` is a decimal string, not a number, to avoid float
rounding. Empty `vendors` means nothing has been accepted yet.

---

## 4. PO/PI — BREAKING for **all** project kinds

These two apply to fabrication and assembly as much as component sourcing.

### 4.1 `POST /customer/orgs/{orgId}/po/projects/{projectId}` now requires `vendorOrgId`

```jsonc
{
  "vendorOrgId": "uuid",        // NEW — required
  "billingProfileId": "uuid",
  "shippingAddressId": "uuid"
}
```

Previously the backend inferred the vendor from whichever quote was accepted at that moment. That
was a real bug, not just an inconvenience: **if the customer's acceptance changed between page load
and clicking "Issue PO", they got a formal PO addressed to a vendor they never chose — silently.**

Now you name the vendor and the backend validates it. Send the vendor whose quote the user is
looking at.

| response | meaning |
| --- | --- |
| `409 PO_PI_NO_ACCEPTED_QUOTE` | that vendor has no accepted quote on the project — the acceptance changed, or the wrong vendor was sent |
| `409 PO_PI_ALREADY_ACTIVE` | unchanged — an agreement is already in flight |

Treat the first as "refresh and show the user what is actually accepted", not as a retryable error.

### 4.2 `quote.offerId` can be `null`

The `quote` block on every PO/PI response gains a nullable `offerId`:

```jsonc
"quote": {
  "offerId": "uuid | null",   // CHANGED — was always a uuid
  "vendorOrgId": "uuid",
  "currency": "INR",
  "subtotalAmount": 12500,
  "totalAmount": 14750,
  "costBreakdown": { }        // null for component sourcing
}
```

`null` for component sourcing, because a vendor's quote there is **N accepted BOM lines summed** —
there is no single offer to point at. Always a uuid for fabrication and assembly.

`costBreakdown` is null for component sourcing for the same reason: it is shaped by fabrication's
fixed cost parameters and a per-line basket does not reduce to them.

If you use `offerId` to link back to a quote, guard it. If you don't use it, nothing to do.

**Affected endpoints** — all eight that return an agreement:

```
customer:  GET/POST /po/projects/{projectId}
           POST     /po/projects/{projectId}/pi
           GET      /po
vendor:    GET      /po/projects/{projectId}
           POST     /po/projects/{projectId}/po-response
           POST     /po/projects/{projectId}/pi
           GET      /po
```

### 4.3 `GET /customer/orgs/{orgId}/po/projects/{projectId}` returns a LIST

```jsonc
// was: a single agreement object
{ "agreements": [ { /* … */ }, { /* … */ } ] }
```

A component-sourcing project is bought from several vendors at once, so it carries **one agreement
per vendor**. It previously returned whichever agreement was updated most recently — an arbitrary
one of N, with no sign the others existed. Fabrication and assembly still return at most one, now
inside the array.

**The `404` is gone when a project has no agreements.** It is now `200` with `agreements: []`. A
`404` from this endpoint means only "project not found". If you branch on 404 for "no PO raised
yet", switch to `agreements.length === 0`.

The vendor-side `GET /vendor/orgs/{orgId}/po/projects/{projectId}` is **unchanged** — a vendor sees
only its own agreement.

### 4.4 `POST /customer/orgs/{orgId}/payments/checkout` now requires `vendorOrgId`

```jsonc
{
  "projectId": "uuid",
  "vendorOrgId": "uuid",   // NEW — required, every project kind
  "segments": [ /* … */ ],
  "installments": [ /* … */ ]
}
```

A project can carry one live order **per vendor**, so "check out this project" is ambiguous once
it is sourced from several. You name whose basket is being paid for; the backend gates on that
vendor's PO/PI agreement and bills only their lines.

For fabrication and assembly this is simply the accepted vendor — the same one you now send to
`POST /customer/orgs/{orgId}/po/projects/{projectId}`.

**Component sourcing:** only offers belonging to that vendor may be listed in the segment payload.
A `CHECKOUT_OFFER_NOT_FOUND` on an offer you can see in the grid usually means it belongs to a
different vendor than the one you named.

**Paying several vendors on one project is N separate checkouts**, one per vendor, each with its
own order, total and payment. That is intended, not a workaround.

### 4.5 `GET /customer/orgs/{orgId}/payments/project/{projectId}` is grouped by vendor

```jsonc
// was
{ "projectId": "…", "hasOrder": true, "order": {…}, "installments": [], "payments": [], "receipts": [] }

// now
{ "projectId": "…",
  "orders": [
    { "vendorOrg": { "id", "name" }, "order": {…}, "installments": [], "payments": [] }
  ],
  "receipts": [ … ] }
```

A project can have one live order per vendor, each with its own total, currency and payment
schedule, so they are listed rather than collapsed. It previously returned an arbitrary one.

- **`hasOrder` is gone** — use `orders.length > 0`.
- **`order`, `installments`, `payments` moved inside each entry.** There is no top-level order.
- **`receipts` is unchanged** and stays project-wide: it spans the whole history, including orders
  from vendors with nothing live now.
- Totals are never summed across entries — currencies can differ.

### 4.6 `POST /customer/orgs/{orgId}/po/projects/{projectId}/pi-response` now requires `vendorOrgId`

The customer's accept/reject of a PI:

```jsonc
{ "action": "accept", "vendorOrgId": "uuid" }          // NEW field, required
{ "action": "reject", "rejectionNote": "…", "vendorOrgId": "uuid" }
```

A project can carry one agreement per vendor, so "accept the PI" is ambiguous. Previously the
backend picked one — a customer looking at vendor B's PI could have accepted vendor A's, which sets
`pi_accepted` and unlocks payment on a basket they never agreed to.

Send the vendor whose PI is on screen. `404` now means "no PI from **that** vendor awaiting a
response".

**Both vendor-side endpoints are unchanged** — `po-response` (the vendor answering a PO) and `pi`
(the vendor issuing one). In each case the vendor is the caller, so there is nothing to name.

### 4.7 Not yet available: PO/PI for component sourcing

Component sourcing still returns `400 PO_PI_UNSUPPORTED_KIND` from the PO/PI endpoints, and its
checkout cannot complete. Quoting, forwarding, the grid and acceptance all work end to end — the
commercial half lands in the next release. Build sections 1 and 2 now; don't wire a CS checkout
button yet.
