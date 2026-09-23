# 34 — Units of measure and packaging: frontend integration

Everything a client needs for the two platform-wide lists: the endpoints, their filters, the
request and response shapes, the screens to build, and the errors to handle by name. The design
reasoning lives in the code — `src/db/schema/uom.ts`, `packaging.ts` and `catalogue-request.ts`
for the tables, and `src/features/uom/`, `src/features/packaging/` and
`src/features/catalogue-requests/` for the rules.

**Status (23 Sep 2026)**

| | Units (`uoms`) | Packaging (`packagings`) |
|---|---|---|
| Built | ✅ on main | ✅ table + list API on `feat/uom-rollout` |
| Migrations | `0107`–`0109` | `0110`, `0111` |
| Seeded by | `npm run db:seed-units` — 19 units | `npm run db:seed-packagings` — 6 forms |
| Organizations can | read + **request** a new one | read + **request** a new one |

**Requests are one flow for both lists** (migrations `0113`–`0115`, on `feat/uom-rollout`): asking
for a unit and asking for a packaging are the same conversation, so they share one endpoint and
staff work one queue.

> ### Breaking changes — read this first if you built against an earlier version
>
> **1. The unit-request endpoints are replaced by catalogue requests.** Same behaviour, one extra
> field (`kind`), and they now serve packaging too:
>
> | Gone | Use instead |
> |---|---|
> | `POST /api/v1/orgs/{orgId}/uom-requests` | `POST /api/v1/orgs/{orgId}/catalogue-requests` — body now carries `kind: "uom" \| "packaging"` |
> | `GET /api/v1/orgs/{orgId}/uom-requests` | `GET /api/v1/orgs/{orgId}/catalogue-requests` — optional `?kind=` filter |
> | `GET /api/v1/platform/uom-requests` | `GET /api/v1/platform/catalogue-requests` |
> | `POST /api/v1/platform/uom-requests/{id}/approve` | `POST /api/v1/platform/catalogue-requests/{id}/approve` |
> | `POST /api/v1/platform/uom-requests/{id}/reject` | `POST /api/v1/platform/catalogue-requests/{id}/reject` |
>
> **What changed in the shapes** (§4, §5):
>
> | Before | Now |
> |---|---|
> | `UomRequest` | `CatalogueRequest` — plus `kind` |
> | `request.uom` (the approved unit) | `request.created` — `{ id, code }` in the list `kind` names |
> | `category` always present | `category` is `null` on a packaging request |
> | `UomRequestApproval` = `{ request, uom }` | `CatalogueRequestApproval` = `{ request, uom, packaging }` — one is null |
> | `UOM_REQUEST_PENDING`, `UOM_REQUEST_NOT_PENDING`, `UOM_REQUEST_NOT_FOUND` | `CATALOGUE_REQUEST_*` (§8) |
> | `error.details.uom` on a duplicate | `error.details.existing` |
>
> **2. The per-org unit endpoints are removed** (from the version before that):
> `/api/v1/{customer|vendor}/orgs/{orgId}/uoms` (create, list, get, edit). An organization can no
> longer create or edit a unit; it reads one shared list and requests what it needs. The `Uom`
> response lost `orgId` and `createdByMembership`, and the permission keys `uom:create`,
> `uom:update`, `uom:view` are gone from the access editor. **The seeded unit list also changed** —
> no packaging entries, British spelling, new codes (§9).

**Nothing consumes either list yet.** Quotes, orders and receipts do not accept a unit or packaging
id so far — that is the next step (§10). So today this is: the organization's list, request and
picker screens, and the platform's management screens.

---

## 1. The model

**Two lists, deliberately separate.**

- **A unit** is a fixed amount. A kilogram is a kilogram wherever it is written, so a quantity can
  be counted in one and compared with another.
- **A packaging** is a container whose contents vary: one box holds 100 pieces, the next 50. "2 box"
  says nothing about how much arrived.

So a quantity is counted in a **unit**, and the packaging travels beside it:
**`10000 pcs on 2 reels`**, never `2 reel`. **Never bind a quantity field to the packaging list.**

Both lists work the same way otherwise:

- **One list for the whole platform.** Every organization, from either portal, sees the same rows,
  so a vendor's quote and the customer's order name the same row and nothing needs mapping.
- **Only the platform writes.** Staff create, edit, disable and re-enable. **Nothing is ever
  deleted.**
- **Identified by `code`,** derived by the server from the name — `Numbers` → `uom-numbers`,
  `Cut Tape` → `pkg-cut-tape`. Nobody sends a code and it never changes. **Key your cache and
  routes by `code`.** The `id` (uuid) is in every response too.

### Who can do what

| Action | Any member of an org (either face) | Platform staff |
|---|---|---|
| View the units / packagings | ✅ active only | ✅ all, filterable by status |
| Request a new unit or packaging | ✅ | — |
| See their org's requests | ✅ | ✅ every org's, one queue |
| Create / edit / disable / re-enable | ❌ | ✅ |
| Approve / reject a request | ❌ | ✅ |
| Delete anything | ❌ | ❌ never |

No permission keys: an org member needs only to be a member (from either face); a platform user
needs a platform membership.

---

## 2. Conventions

| Topic | Rule |
|---|---|
| Auth | `Authorization: Bearer <access token>` on every call |
| Responses | The object itself — `{ "id": …, "code": … }`, not wrapped in `{ "data": … }` |
| Lists | `{ "<items>": [...], "pagination": { "total", "limit", "offset" } }` — the unit list also carries `counts` |
| Ordering | By name ascending (`?sort=desc` flips it). Requests: see §3 |
| Deletes | **None.** `status: "disabled"` is retirement |
| Unknown fields | Every body is `.strict()`: a typo'd or stale field is a `400`, not ignored — including `code` |
| Case in the path | `/platform/uoms/UOM-NOS` and `…/uom-nos` are the same row |
| Time | ISO 8601 UTC strings |
| Errors | `{ "error": { "message", "code", "details"? }, "requestId" }` — §8 |

---

## 3. Endpoints

### For organizations (neutral — no portal in the path)

| # | Method | Path | Who | Body → Returns |
|---|---|---|---|---|
| N1 | GET | `/api/v1/uoms` | any signed-in user | → `UomList` (active only) |
| N2 | POST | `/api/v1/orgs/{orgId}/catalogue-requests` | any member of `orgId`, either face | `CreateCatalogueRequest` → `CatalogueRequest` (**201**) |
| N3 | GET | `/api/v1/orgs/{orgId}/catalogue-requests` | any member of `orgId`, either face | → `CatalogueRequestList` |
| N4 | GET | `/api/v1/packagings` | any signed-in user | → `PackagingList` (active only) |

The same paths serve the customer portal and the vendor portal — there is no `/customer/…` or
`/vendor/…` version.

### For the platform

| # | Method | Path | Body → Returns |
|---|---|---|---|
| P1 | GET | `/api/v1/platform/uoms` | → `UomList` (all statuses) |
| P2 | POST | `/api/v1/platform/uoms` | `CreateUom` → `Uom` (**201**) |
| P3 | PATCH | `/api/v1/platform/uoms/{code}` | `UpdateUom` → `Uom` |
| P4 | GET | `/api/v1/platform/catalogue-requests` | → `CatalogueRequestList` (both kinds) |
| P5 | POST | `/api/v1/platform/catalogue-requests/{id}/approve` | `ApproveCatalogueRequest` → `CatalogueRequestApproval` |
| P6 | POST | `/api/v1/platform/catalogue-requests/{id}/reject` | `RejectCatalogueRequest` → `CatalogueRequest` |
| P7 | GET | `/api/v1/platform/packagings` | → `PackagingList` (all statuses) |
| P8 | POST | `/api/v1/platform/packagings` | `CreatePackaging` → `Packaging` (**201**) |
| P9 | PATCH | `/api/v1/platform/packagings/{code}` | `UpdatePackaging` → `Packaging` |

**One request flow, two catalogues.** N2 takes a `kind` — `uom` or `packaging` — and P4's queue
carries both, so staff work a single inbox. Filter by `kind` to see one list at a time.

**There is no single-row endpoint** for either list (`GET …/uoms/{code}`). Both lists are small and
every row carries every field — look one up in the list you already have.

### Query parameters

**N1 / N4 — the organization lists**

| Param | Values | Default | Note |
|---|---|---|---|
| `search` | free text | — | Matches the **code, name or symbol**; case-insensitive substring. `%` and `_` match literally |
| `category` | one of §4 | — | **Units only.** Narrow to one dimension — a quantity field should send this |
| `sort` | `asc` \| `desc` | `asc` | By name |
| `limit` | 1–200 | **200** | The default is the whole list in one call |
| `offset` | ≥ 0 | 0 | |

**Neither has a `status` parameter.** Both are **always active rows only** — they are what an
organization picks from, and a retired row is by definition not pickable (§6.4).

**P1 / P7 — the platform lists**

Same parameters, plus:

| Param | Values | Default | Note |
|---|---|---|---|
| `status` | `active` \| `disabled` | **none — everything** | Returns every row, disabled included, unless a status is sent |

**N3 and P4 — request lists**

| Param | Values | Default |
|---|---|---|
| `kind` | `uom` \| `packaging` | both |
| `status` | `pending` \| `approved` \| `rejected` | all |
| `limit` | 1–200 | 50 |
| `offset` | ≥ 0 | 0 |

Both order **pending first**, then newest first — so the top is always what is waiting on a
decision.

All filters combine.

---

## 4. Response types

Generate them from `/docs.json` (components `Uom`, `UomCounts`, `UomList`, `Packaging`,
`PackagingList`, `CatalogueRequest`, `CatalogueRequestList`, `CatalogueRequestApproval`), or copy
these:

```ts
type Pagination = { total: number; limit: number; offset: number };
type Status = 'active' | 'disabled';

/** The dimension a unit measures — what decides whether two quantities are comparable at all. */
type UomCategory =
  | 'quantity'   // Pieces, Numbers, Each, Lot, Pair, Panel
  | 'weight'     // Gram, Kilogram, Ounce
  | 'length'     // Millimetre, Centimetre, Metre, Mil, Inch, Micrometre
  | 'area'       // (none seeded yet)
  | 'volume'     // Litre
  | 'time'       // Hour
  | 'packaging'  // NOT USED any more — packaging is its own list
  | 'set'        // Set, Kit
  | 'assembly'   // (none seeded yet)
  | 'service';   // (none seeded yet)

type Uom = {
  id: string;
  code: string;               // 'uom-numbers' — derived from the name at creation, never changes
  name: string;               // 'Numbers' — the label
  symbol: string;             // 'nos' — printed next to a quantity. Case-SENSITIVE
  category: UomCategory;      // never changes once created
  description: string | null; // the picker's help line
  status: Status;
  createdAt: string;
  updatedAt: string;
};

type UomCounts = {
  total: number;
  active: number;
  disabled: number;
  categories: number; // DISTINCT categories in use, not how many exist
};

type UomList = { uoms: Uom[]; counts: UomCounts; pagination: Pagination };

type Packaging = {
  id: string;
  code: string;               // 'pkg-reel' — derived from the name, never changes
  name: string;               // 'Reel' — the label
  symbol: string;             // 'reel' — the name lower-cased; printed in running text
  description: string | null;
  status: Status;
  createdAt: string;
  updatedAt: string;
};

// No `counts` here — the list is a handful of rows.
type PackagingList = { packagings: Packaging[]; pagination: Pagination };

type CatalogueKind = 'uom' | 'packaging';
type CatalogueRequestStatus = 'pending' | 'approved' | 'rejected';

/**
 * A person on a request. Null when the membership was removed. `portalType` is the face the
 * membership belongs to: the request routes are portal-neutral, so a customer-face member can see
 * a request filed by a vendor-only member — don't look that `membershipId` up in your own portal's
 * member list. A reviewer is always 'platform'.
 */
type PersonRef = {
  membershipId: string;
  name: string | null; // null when the user never set a full name
  portalType: 'customer' | 'vendor' | 'platform';
} | null;

type CatalogueRequest = {
  id: string;
  kind: CatalogueKind;            // which list it is for
  org: { id: string; name: string | null };
  requestedBy: PersonRef;
  // What the org ASKED for. An approval may have corrected these — `created` is what exists.
  name: string;
  symbol: string;
  category: UomCategory | null;   // always null on a packaging request
  reason: string | null;
  status: CatalogueRequestStatus;
  reviewedBy: PersonRef;          // null while pending
  reviewedAt: string | null;      // null while pending
  rejectReason: string | null;    // set only when rejected — the answer to show the org
  // Set only when approved: the entry it became, in the list `kind` names.
  created: { id: string; code: string } | null;
  createdAt: string;
  updatedAt: string;
};

type CatalogueRequestList = { requests: CatalogueRequest[]; pagination: Pagination };

// The entry is under the field its `kind` names; the other is null.
type CatalogueRequestApproval = {
  request: CatalogueRequest;
  uom: Uom | null;
  packaging: Packaging | null;
};
```

### Example — N1

```json
GET /api/v1/uoms?category=quantity

{
  "uoms": [
    {
      "id": "3c1e…",
      "code": "uom-numbers",
      "name": "Numbers",
      "symbol": "nos",
      "category": "quantity",
      "description": "A count of individual items; the usual wording in Indian manufacturing.",
      "status": "active",
      "createdAt": "2026-09-23T05:33:00.000Z",
      "updatedAt": "2026-09-23T05:33:00.000Z"
    }
  ],
  "counts": { "total": 19, "active": 19, "disabled": 0, "categories": 6 },
  "pagination": { "total": 6, "limit": 200, "offset": 0 }
}
```

### Example — N4

```json
GET /api/v1/packagings

{
  "packagings": [
    {
      "id": "7b41…",
      "code": "pkg-reel",
      "name": "Reel",
      "symbol": "reel",
      "description": "Circular carrier that holds and dispenses components, the usual form for SMT parts.",
      "status": "active",
      "createdAt": "2026-09-23T05:48:11.000Z",
      "updatedAt": "2026-09-23T05:48:11.000Z"
    }
  ],
  "pagination": { "total": 6, "limit": 200, "offset": 0 }
}
```

### Example — a unit request, once approved

```json
{
  "id": "9a4d…",
  "kind": "uom",
  "org": { "id": "013a…", "name": "Acme Electronics" },
  "requestedBy": { "membershipId": "c607…", "name": "Priya", "portalType": "vendor" },
  "name": "Sq. Dm",
  "symbol": "sqdm",
  "category": "area",
  "reason": "Bare-board fabrication is priced per area",
  "status": "approved",
  "reviewedBy": { "membershipId": "caa3…", "name": "XOR - Admin", "portalType": "platform" },
  "reviewedAt": "2026-09-23T06:05:11.402Z",
  "rejectReason": null,
  "created": { "id": "5b7e…", "code": "uom-square-decimetre" },
  "createdAt": "2026-09-23T05:58:40.117Z",
  "updatedAt": "2026-09-23T06:05:11.402Z"
}
```

Staff approved it under a corrected name, so the request still reads `Sq. Dm` (what was asked)
while `created.code` is `uom-square-decimetre` (what exists). A packaging request looks the same
with `kind: "packaging"`, `category: null`, and a `pkg-…` code in `created`.

---

## 5. Request bodies

### N2 — request a unit or a packaging

The body is discriminated on `kind`, so each shape asks only for what that list needs:

```ts
type CreateCatalogueRequest =
  | {
      kind: 'uom';
      name: string;          // 1–60 chars, must contain a letter or digit
      symbol: string;        // required, 1–16 chars, stored exactly as typed
      category: UomCategory; // REQUIRED — what the unit measures
      reason?: string;       // 1–500 chars — why the org needs it
    }
  | {
      kind: 'packaging';
      name: string;          // 1–60 chars
      symbol?: string;       // ≤ 60; DEFAULTS to the name lower-cased
      reason?: string;       // a `category` here is a 400 — a box measures nothing
    };
```

### P2 — create a unit (platform)

```ts
type CreateUom = {
  name: string;          // 1–60, must contain a letter or digit — the code is derived from it
  symbol: string;        // 1–16, case-sensitive
  category: UomCategory; // cannot be changed later — ask the user to confirm it
  description?: string;  // ≤ 500
};
```

### P3 — edit a unit (platform)

```ts
type UpdateUom = {
  name?: string;
  symbol?: string;
  description?: string | null; // null CLEARS it; omitted leaves it alone
  status?: Status;             // 'disabled' retires, 'active' brings back
};
```

At least one field; an empty body is a `400`. **`category` is not accepted** (a `400` as an unknown
field) — see §6.3. A rename does **not** change the code.

### P8 — create a packaging (platform)

```ts
type CreatePackaging = {
  name: string;         // 1–60, must contain a letter or digit — the code is derived from it
  symbol?: string;      // ≤ 60; DEFAULTS to the name lower-cased ('Cut Tape' -> 'cut tape')
  description?: string; // ≤ 500
};
```

Only the name is required. There is no `category`: a packaging measures nothing.

### P9 — edit a packaging (platform)

```ts
type UpdatePackaging = {
  name?: string;
  symbol?: string;             // does NOT follow a rename — send it to change it
  description?: string | null; // null CLEARS it
  status?: Status;
};
```

### P5 — approve a request (platform)

```ts
type ApproveCatalogueRequest = {   // every field optional
  name?: string;
  symbol?: string;
  category?: UomCategory; // unit requests only — sending it on a packaging one is a 400
  description?: string;
};
```

An **empty body `{}` creates the entry exactly as asked.** Send a field only to correct it. The
response carries the entry under `uom` or `packaging`, whichever the request was for.

### P6 — reject a request (platform)

```ts
type RejectCatalogueRequest = { reason: string }; // required, 1–500 — the only answer the org gets
```

---

## 6. Rules that shape the screens

### 6.1 The name decides the code

The code is the name lower-cased, accents folded, every run of other characters turned into one
hyphen, with a prefix:

| Name | Code |
|---|---|
| `Numbers` | `uom-numbers` |
| `Square Decimetre` | `uom-square-decimetre` |
| `Numbers.` | `uom-numbers` — collides with `Numbers` |
| `Cut Tape` | `pkg-cut-tape` |
| `###` | rejected `400` — nothing to build a code from |

On the platform create forms, show the code the name will produce, live — it is permanent.

### 6.2 What is unique

| Axis | Units | Packaging |
|---|---|---|
| Code | exact — `UOM_CODE_EXISTS` | exact — `PACKAGING_CODE_EXISTS` |
| Name | case-insensitive — `UOM_NAME_EXISTS` | case-insensitive — `PACKAGING_NAME_EXISTS` |
| Symbol | case-**sensitive** (`m` ≠ `M`) — `UOM_SYMBOL_EXISTS` | case-**insensitive** (these are words) — `PACKAGING_SYMBOL_EXISTS` |

**A duplicate name can come back as either the name error or the code error**, since the code is
derived from the name and the database reports whichever constraint it hit first. Treat both the
same way: show them **against the name field**.

Never lower-case a **unit** symbol input: `m` is a metre where `M` is the mega prefix.

### 6.3 A unit's category is permanent

Every quantity recorded in a unit depends on what the unit measures, so the category can never be
edited. Make it an explicit choice on the create and approve forms. If it was wrong, disable the
unit and create a correct one. Packaging has no category at all.

### 6.4 Nothing is deleted — disabled rows

- Disabling stops **new** use. Re-enable with `PATCH { "status": "active" }`.
- A disabled row **disappears from N1 / N4** but stays in P1 / P7.
- A document that already names a disabled row (an old order or receipt, once these are wired in)
  will return its name and symbol **with the document itself** — you will not need the list to
  render it.

### 6.5 The request flow (both kinds)

1. The org picks the `kind` and fills the form → **N2**. A unit asks for a category; a packaging
   does not and its symbol is optional.
2. If the entry already exists — by name, or by the symbol it would print — the answer is
   **`409 UOM_ALREADY_EXISTS`** or **`409 PACKAGING_ALREADY_EXISTS`**, with the existing entry in
   `error.details.existing` as `{ code, status }`.
   - `status: "active"` → tell the user to pick that one instead.
   - `status: "disabled"` → it exists but was withdrawn; the user should ask the platform to
     re-enable it rather than request a new one.
3. If a request for the same name **and the same kind** is still pending anywhere on the platform →
   **`409 CATALOGUE_REQUEST_PENDING`**. The same name under the *other* kind is fine.
4. The request shows as `pending` in **N3** until staff decide.
5. Staff **approve** (P5): the entry appears in N1 / N4 for everyone, and the request shows
   `approved` with `created.code`. Or staff **reject** (P6): `rejected`, with `rejectReason`.
6. A decision is final. A rejected name can be asked for again as a new request.

There is no notification yet — the org sees the outcome by reloading N3.

### 6.6 Approving on the platform

- `{}` approves as asked. Pre-fill the form with the request's `name`, `symbol`, `category` so
  staff edit only what needs correcting, and hide the category field on a packaging request —
  sending it is a `400`.
- If the name or symbol was taken since the request was filed, P5 returns the same `409` as a
  direct create and **the request stays pending** — correct the field and approve again, or reject.
- Deciding an already-decided request is `409 CATALOGUE_REQUEST_NOT_PENDING` (someone got there
  first) — refresh the queue.

### 6.7 Counts (units only)

`counts` on N1 and P1 is for the header above the list.

- **N1:** counts over **active units only** — `disabled` is always `0`.
- **P1:** counts over **all units**, narrowed by `search` only — **not** by the `status` or
  `category` filters, because they label those filters. So with `?status=active`, P1 can still show
  `disabled: 1`, and `counts.total` differs from `pagination.total`. Use `pagination.total` for
  "showing N", and `counts` for the filter labels.

The packaging list has no `counts`: with a handful of rows, `pagination.total` is the only number
a header needs.

### 6.8 Limits

| Field | Units | Packaging |
|---|---|---|
| `name` | 60 | 60 |
| `symbol` | 16 | 60 |
| `description` | 500 | 500 |
| `reason`, reject `reason` | 500 | — |

All trimmed; whitespace-only fails the minimum.

---

## 7. Screens to build

### Organization side (customer portal and vendor portal — same calls)

| Screen | Calls |
|---|---|
| **Units list** (read-only) | N1. Show name, code (muted, monospace), symbol, category, description. Filter by category, search. **No create / edit / delete buttons.** |
| **Packaging list** (read-only) | N4. Name, code, symbol, description. **No create / edit buttons** — ask through N2 |
| **Request an entry** (form / modal) | N2. Pick `kind` first: a unit asks for symbol + category, a packaging for a name (symbol optional). Handle the `…_ALREADY_EXISTS` and `CATALOGUE_REQUEST_PENDING` 409s per §6.5 |
| **My requests** | N3, filter by `kind` and `status`. Status badge; `rejectReason` when rejected; `created.code` when approved |
| **Unit picker** (on quantity fields, later — §10) | N1 with `category=…` — label = `name`, suffix = `symbol`, store `code` |
| **Packaging picker** (beside a quantity, later) | N4 — never as the quantity's own unit (§1) |

Remove from the old build: the org-level "create unit", "edit unit", "disable unit" actions, the
seed-the-common-units action, and the `uom:*` entries in the access editor.

### Platform side

| Screen | Calls |
|---|---|
| **Units management** | P1 (default: all; status tabs from `counts`), P2 create, P3 edit / disable / re-enable |
| **Requests queue** (both lists) | P4 (pending first; `kind` filter); open one → P5 approve (pre-filled) or P6 reject (reason required) |
| **Packaging management** | P7 (default: all), P8 create, P9 edit / disable / re-enable |

---

## 8. Errors

| Status | `code` | Where | What to do |
|---|---|---|---|
| 400 | `BAD_REQUEST` | any body | Validation — the message names the field: unknown field (incl. `category` on P3), blank or too long, no letter/digit in a name, empty PATCH |
| 400 | `BAD_REQUEST` | N2, N3 | `Invalid organization id` — `orgId` is not a uuid; a routing bug |
| 401 | `UNAUTHORIZED` | all | Refresh the token, then re-auth |
| 403 | `FORBIDDEN` | N2, N3 | `Not a member of this organization` |
| 403 | `FORBIDDEN` | P1–P9 | `No platform access` |
| 404 | `UOM_NOT_FOUND` | P3 | No unit has that code |
| 404 | `PACKAGING_NOT_FOUND` | P9 | No packaging has that code |
| 404 | `CATALOGUE_REQUEST_NOT_FOUND` | P5, P6 | No request has that id |
| 409 | `UOM_CODE_EXISTS` / `UOM_NAME_EXISTS` | P2, P3, P5 | That unit name is taken — show on the name field (§6.2) |
| 409 | `UOM_SYMBOL_EXISTS` | P2, P3, P5 | Symbol taken |
| 409 | `PACKAGING_CODE_EXISTS` / `PACKAGING_NAME_EXISTS` | P8, P9 | That packaging name is taken — show on the name field |
| 409 | `PACKAGING_SYMBOL_EXISTS` | P8, P9 | Symbol taken (case-insensitively) |
| 409 | `UOM_ALREADY_EXISTS` / `PACKAGING_ALREADY_EXISTS` | N2 | It exists — `error.details.existing = { code, status }`; §6.5 |
| 409 | `CATALOGUE_REQUEST_PENDING` | N2 | Same name and kind already requested and waiting |
| 409 | `CATALOGUE_REQUEST_NOT_PENDING` | P5, P6 | Already decided — `error.details.status`; refresh |
| 400 | `CATALOGUE_REQUEST_CATEGORY_NOT_ALLOWED` | P5 | `category` sent when approving a packaging request |

`UOM_DISABLED` and `PACKAGING_DISABLED` (409) are returned by no endpoint here: you will meet them
on a quote, order or receipt form once those accept a unit or packaging, when the chosen one was
disabled in the meantime.

---

## 9. The seeded lists

### Units — 19, all active

| Name | Code | Symbol | Category |
|---|---|---|---|
| Pieces | `uom-pieces` | `pcs` | quantity |
| Numbers | `uom-numbers` | `nos` | quantity |
| Each | `uom-each` | `ea` | quantity |
| Lot | `uom-lot` | `lot` | quantity |
| Pair | `uom-pair` | `pair` | quantity |
| Panel | `uom-panel` | `pnl` | quantity |
| Set | `uom-set` | `set` | set |
| Kit | `uom-kit` | `kit` | set |
| Millimetre | `uom-millimetre` | `mm` | length |
| Centimetre | `uom-centimetre` | `cm` | length |
| Metre | `uom-metre` | `m` | length |
| Mil | `uom-mil` | `mil` | length |
| Inch | `uom-inch` | `in` | length |
| Micrometre | `uom-micrometre` | `µm` | length |
| Gram | `uom-gram` | `g` | weight |
| Kilogram | `uom-kilogram` | `kg` | weight |
| Ounce | `uom-ounce` | `oz` | weight |
| Litre | `uom-litre` | `L` | volume |
| Hour | `uom-hour` | `hr` | time |

Notes a screen may need:

- **`Mil` is a thousandth of an INCH** (0.001 in = 25.4 µm), the unit PCB track width and spacing
  are specified in — **not** a millilitre.
- **`Litre` prints as a capital `L`**: lower-case `l` reads as the digit 1 ("5 l" looks like "51").
- **`Ounce` is a weight.** PCB copper "1 oz" means ounces per square foot (about 35 µm) — record
  copper thickness in µm instead.
- **Panels and boards are different counts** — how many boards a panel holds differs per design.
- **`Pieces`, `Numbers` and `Each` all mean one countable item.** All three exist because vendors
  write all three; nothing converts between them yet.

**Codes changed from the earlier list:** `uom-nos` → `uom-numbers`, `uom-piece` → `uom-pieces`,
`uom-meter` → `uom-metre`. `Reel`, `Tray`, `Tube`, `Box`, `Carton`, `Pallet`, `Roll` and `Jar` are
**no longer units** — they are packaging now.

### Packaging — 6, all active

| Name | Code | Symbol |
|---|---|---|
| Bag | `pkg-bag` | `bag` |
| Box | `pkg-box` | `box` |
| Reel | `pkg-reel` | `reel` |
| Strip | `pkg-strip` | `strip` |
| Tray | `pkg-tray` | `tray` |
| Tube | `pkg-tube` | `tube` |

Cut Tape, Partial Reel, Bulk, Carton, Pallet, Roll and Jar are known and will be added when needed.

---

## 10. Not built yet

1. **Units and packaging on quotes, orders and receipts.** Next: every quote form (component
   sourcing, fabrication, assembly, box build) gets a unit picker sending a `uomCode`; in v1 only
   `quantity` and `set` units are accepted there. A separate note will follow.
2. **Decimal quantities** (kg, m, L with decimals) — later; quantities are whole numbers today, so
   weight, length and volume units cannot be used on a line yet.
3. **Unit conversions** ("1 box = 100 pcs", "1 panel = 6 boards") — later.
4. **Usage counts** ("used by 8 materials") — once units and packagings are referenced.
5. **Notifications** when a request is decided — the org reloads N3 for now.
