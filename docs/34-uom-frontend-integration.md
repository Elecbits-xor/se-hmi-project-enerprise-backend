# 34 — Units of measure (UOM master): frontend integration

This file holds only what a client needs: the four endpoints, the exact request and response
shapes, the rules that decide what the screens may offer, and the errors worth handling by name.
The design reasoning lives in the code comments — `src/db/schema/uom.ts` for the table and
`src/features/uom/uom.service.ts` for the rules.

**Status: built, committed, not yet in use anywhere.** 4 endpoints, all registered in `/docs.json`
(`GET /docs` for the UI), schema migration `0102_add-uom-master`. Three caveats before you start,
and the third is the one that decides what you can ship:

- **Confirm the migration is applied** in the environment you point at. `0102` creates the `uoms`
  table and its two enums; against a database that has not had it applied, every one of these
  endpoints fails as `500`.
- **Not permission-gated.** Every route is behind authentication and org membership, but no
  `checkPermission` is attached, so today any member of the org may create, rename and retire
  units. When permissions land these routes will start returning `403` to members without the new
  keys — so render actions from your own role state and treat a `403` as "not allowed" rather than
  as a bug.
- **Nothing consumes the master yet.** No other table has a foreign key to `uoms`. Order lines and
  invoice lines still carry a free-text `unit`, and receipt lines still carry the old two-value
  `unit_of_measure` enum (`pcs`, `panel`). So this feature is a **settings screen today** — build
  the master list and its editor, but do not yet repoint a quantity field on an order, invoice or
  receipt form at it, because the backend will not accept a `uomId` on those lines. §10 has the
  sequence for when that lands.

---

## 1. The model, in one paragraph

A **unit of measure** is one of the things an org may count, weigh, measure or bill in — `Nos`,
`Reel`, `Kg`, `Sq. Dm`, `Hours`. The master is the closed set those lines will eventually draw
from, and it is **per organization**: each company decides that it sells in reels, rather than the
platform deciding it for everybody. Two companies may each hold their own `uom-nos` and they are
different rows.

A unit is identified in the API by its **code**, which the server derives from the name — `Nos`
becomes `uom-nos`. You never send a code, and you cannot edit one. The `id` (a uuid) is in every
response for completeness, but no endpoint takes it: **key your cache and your routes by `code`.**

The master is org-scoped, not portal-scoped — a reel is a reel whether the org is buying or selling
that day — so the identical router is mounted on both the customer and the vendor tree, and which
one you call is decided by the portal your screen already lives in, never by the data.

---

## 2. Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1/{portal}/orgs/{orgId}/uoms`, where `{portal}` is `customer` or `vendor` and `{orgId}` is the caller's own org. |
| Auth | `Authorization: Bearer <access token>`. The membership for `{orgId}` is resolved server-side per request; a non-member gets `403` (`FORBIDDEN`, "Not a member of this organization"). |
| Responses | The object itself, unwrapped — `{ "id": …, "code": … }`, not `{ "data": … }`. |
| Lists | `{ "uoms": [...], "counts": { … }, "pagination": { "total", "limit", "offset" } }`. `limit` 1–200, **default 50**; `offset` default 0. Both differ from the locations API (1–100, default 20) — a unit picker wants the whole master in one call, and 50 is usually it. `counts` is the summary described in §6.8. |
| Ordering | **By name ascending**, with `code` as the tiebreak. `?sort=desc` flips it. There is no sort-by-date: this list is a picker somebody scans with their eyes, and "which unit was added first" is not a question anyone asks of a catalogue. |
| Creates | `201` with the created row, creator resolved. |
| Updates | `PATCH` only, `200` with the updated row. **At least one field is required**; an empty body is a `400`, not a silent no-op. |
| Deletes | **There are none.** `status: "disabled"` is retirement. See §6.4. |
| Unknown fields | Both bodies are `.strict()`. A typo'd or stale field name is a `400`, not silently ignored — including `code`, which is never accepted. |
| Case in the path | `GET /uoms/UOM-NOS` and `GET /uoms/uom-nos` are the same request. The code is trimmed and lower-cased before the lookup. |
| Time | ISO 8601 UTC strings. |
| Errors | `{ "error": { "message", "code" }, "requestId" }`. §8 lists the codes. |

---

## 3. The endpoint map

`{orgId}` and the `{portal}` prefix are omitted; every path is relative to
`/api/v1/{portal}/orgs/{orgId}`.

| # | Method | Path | Body → Returns |
|---|---|---|---|
| U1 | POST | `/uoms` | `CreateUom` → `Uom` (**201**) |
| U2 | GET | `/uoms` | → `UomList` |
| U3 | GET | `/uoms/{code}` | → `Uom` |
| U4 | PATCH | `/uoms/{code}` | `UpdateUom` → `Uom` |

### U2 query parameters

| Param | Values | Note |
|---|---|---|
| `search` | free text | Matches the **code, the name or the symbol** — whichever the person has in front of them. Case-insensitive, substring. `%` and `_` are escaped, so searching for `_` finds a literal underscore rather than every row. |
| `category` | one of §4's ten | Narrows to one dimension. This is what a quantity field should send, so a weight is never offered where a length belongs. |
| `status` | `active` \| `disabled` | **No default.** See §6.5 — this is the parameter most likely to be forgotten. |
| `sort` | `asc` \| `desc` | Default `asc`. Orders by name. |
| `limit` | 1–200 | Default 50. |
| `offset` | ≥ 0 | Default 0. |

All filters combine.

---

## 4. Response types

Copy these, or generate them from `/docs.json` — the components are `Uom`, `UomCounts` and
`UomList`.

```ts
type Pagination = { total: number; limit: number; offset: number };

/**
 * The DIMENSION a unit measures, and the only thing that can answer whether two quantities
 * are comparable at all — a weight and a length are never the same measurement. Required on
 * create and not inferable later, so the picker must ask for it.
 */
type UomCategory =
  | 'quantity'   // Nos, pieces, panels — countable things
  | 'weight'     // Kg, g
  | 'length'     // m, mm, ft
  | 'area'       // Sq. Dm, sq in — fab is priced per board area
  | 'volume'     // L, ml
  | 'time'       // Hours — already named in order and invoice line comments
  | 'packaging'  // Reel, Tray, Tube, Box — how material arrives, not how much of it
  | 'set'        // a fixed group priced as one (a kit of 4 standoffs)
  | 'assembly'   // a built-up unit (one populated board)
  | 'service';   // a billable engagement (one test run, one setup)

/** Retirement, not deletion. See §6.4. */
type UomStatus = 'active' | 'disabled';

/**
 * Who added the unit, rendered for display. Null when the membership has since been removed;
 * `name` is separately nullable, because a membership can outlive the user having set a full
 * name. Key off `id`, never off `name`.
 */
type MembershipRef = { id: string; name: string | null } | null;

type Uom = {
  id: string;        // uuid. Present for completeness; NO endpoint takes it — use `code`.
  orgId: string;     // always the org in the path
  /**
   * Derived from the name at creation and immutable: 'Nos' -> 'uom-nos'. Unique within the
   * org. This is the value a line will eventually store, the value in the URL, and the value
   * to key a cache by.
   */
  code: string;
  name: string;      // what a human picks it by — 'Nos', 'Reel'
  symbol: string;    // what is printed next to a quantity — 'nos', 'rl', 'kg'. Case-sensitive.
  category: UomCategory;
  description: string | null; // the picker's help line — "how this UOM is used"
  status: UomStatus;
  createdByMembership: MembershipRef;
  createdAt: string; // ISO 8601
  updatedAt: string;
};

/**
 * A summary of the org's master, enough for a header above the list without a second request.
 * Narrowed by `search` and by NOTHING else: see §6.8, which also explains why `counts.total` and
 * `pagination.total` legitimately disagree.
 */
type UomCounts = {
  total: number;      // every unit matching `search`, whatever its status or category
  active: number;
  disabled: number;
  /**
   * How many DISTINCT categories the master uses — not how many exist to choose from. An org
   * holding only Nos, Kg and Reel reports 3, never 10.
   */
  categories: number;
};

type UomList = { uoms: Uom[]; counts: UomCounts; pagination: Pagination };
```

---

## 5. Request bodies

### 5.1 Create — `POST /uoms`

```ts
type CreateUom = {
  name: string;            // required, trimmed, 1–60 chars, must contain a letter or digit
  symbol: string;          // required, trimmed, 1–16 chars, stored EXACTLY as typed
  category: UomCategory;   // required
  description?: string;    // optional, trimmed, ≤ 500 chars
};
```

```json
POST /api/v1/customer/orgs/{orgId}/uoms
{
  "name": "Reel",
  "symbol": "rl",
  "category": "packaging",
  "description": "Full reel as received from the manufacturer"
}
```

```json
201 Created
{
  "id": "6f1c…",
  "orgId": "b2a9…",
  "code": "uom-reel",
  "name": "Reel",
  "symbol": "rl",
  "category": "packaging",
  "description": "Full reel as received from the manufacturer",
  "status": "active",
  "createdByMembership": { "id": "0c74…", "name": "Priya Raman" },
  "createdAt": "2026-09-21T14:41:02.318Z",
  "updatedAt": "2026-09-21T14:41:02.318Z"
}
```

There is **no `code` field to send** and no `status` field either — a unit cannot be created
already retired. Everything except `description` is required: a unit with no category cannot be
compared with anything, and one with no symbol cannot be printed.

### 5.2 Update — `PATCH /uoms/{code}`

```ts
type UpdateUom = {
  name?: string;
  symbol?: string;
  category?: UomCategory;
  description?: string | null; // null CLEARS the help line
  status?: UomStatus;          // 'disabled' retires the unit
};
```

At least one field. An empty body is a `400`. The code is not in this type and is rejected if
sent — see §6.2.

```json
PATCH /api/v1/customer/orgs/{orgId}/uoms/uom-reel
{ "status": "disabled" }
```

---

## 6. The rules that shape the screens

### 6.1 The code is derived from the name, so the name field *is* the code field

`uomCodeOf` lower-cases the name, folds accents, and replaces every run of non-alphanumeric
characters with a single hyphen:

| Name typed | Code created |
|---|---|
| `Nos` | `uom-nos` |
| `Square Feet` | `uom-square-feet` |
| `Metre (m)` | `uom-metre-m` |
| `Mètre` | `uom-metre` — accents are folded, so this and `Metre` collide |
| `Nos.` | `uom-nos` — the trailing dot vanishes, so this and `Nos` collide |
| `###` | *rejected*, `400` — nothing left to build a code from |

Two useful consequences for the UI. First, you can show the user the code they are about to get,
live, by running that same transformation client-side — and you should, because the code is
permanent and the name is the only control over it. Second, a collision is reported as a `409`
rather than silently suffixed: there is no `uom-nos-2`, because a pair nobody can tell apart later
is exactly what a master exists to prevent.

**A name in a non-Latin script is currently rejected.** The slug keeps only `a–z0–9`, so a name
written purely in Devanagari, Chinese or Arabic reduces to an empty slug and comes back as a `400`
("Name must contain at least one letter or digit"). A Latin name with a localised
`description` works today; full script support needs a change to the derivation, not a workaround
in the client.

### 6.2 A rename does NOT move the code — that is deliberate

`PATCH { "name": "Numbers" }` on `uom-reel`… will still be `uom-reel`. The code is a snapshot of
the name the unit was created with, frozen because rows elsewhere will store that string and a code
that followed an edit would move under them.

So `uom-nos` can legitimately end up named "Numbers", and the screen must be able to show that
without looking broken. **Display the name; treat the code as an identifier, not as a label** —
showing both, with the code in a muted monospace, is the honest rendering.

### 6.3 Three things are unique per org, and each has its own error code

| Axis | Rule | Error on collision |
|---|---|---|
| Code | exact | `409 UOM_CODE_EXISTS` |
| Name | case-**insensitive** — `Reel` and `reel` are one unit entered twice | `409 UOM_NAME_EXISTS` |
| Symbol | case-**sensitive**, exact text | `409 UOM_SYMBOL_EXISTS` |

The symbol is case-sensitive on purpose: `m` is a metre where `M` is the mega prefix, so folding
them would merge two units that are not the same thing. Do not lower-case the symbol field in your
form.

`UOM_CODE_EXISTS` is the one to phrase carefully. It fires when two *different* names slug alike,
so the user sent a name they believe is new and got a complaint about a field they never filled in.
Attach it to the **name** input: *"Another unit already uses the code `uom-nos` — try a more
distinct name."*

### 6.4 Nothing is ever deleted

There is no `DELETE`. Every order line, invoice line and stock figure that will eventually name a
unit has to keep resolving forever, so `status: "disabled"` is how a unit leaves the picker.

What retirement does: it stops **new** references. What it does not do: hide the unit from
`GET /uoms/{code}`, which still answers for a disabled unit so that a historical document naming it
can still be rendered. Retiring is also **not blocked** by existing use — the same way a plant can
be retired while buildings are still live inside it. So the confirm dialog should inform
("this unit is used on 12 receipt lines; retiring it stops new ones"), not refuse — though the
count it would need does not exist yet (§10).

Retirement is reversible: `PATCH { "status": "active" }`.

### 6.5 The list has no default status filter — pass one

This is the trap most likely to cost you an afternoon. `GET /uoms` returns active **and** disabled
units, because the two callers want opposite things:

- a **picker** on a form must pass `?status=active`, or it will offer withdrawn units;
- a **settings table** wants everything, so the user can see and reactivate what was retired;
- a **lookup of one code** on a historical document must not filter at all.

A default would have been right for exactly one of those and silently wrong for the others.

### 6.6 `null` clears, omitted leaves alone

Only `description` is nullable. `PATCH { "description": null }` removes the help line;
`PATCH { "symbol": "rl" }` leaves the description exactly as it was. The two are different requests
and a form that sends every field on every save will overwrite things the user did not touch.

### 6.7 Length limits, so your inputs can bound before the server does

| Field | Limit |
|---|---|
| `name` | 60 |
| `symbol` | 16 |
| `description` | 500 |
| `code` (derived) | 52 = `uom-` + 48 slug characters |

All are trimmed server-side, and a value that is only whitespace fails the minimum.

### 6.8 `counts` describes what there is to filter, not what you filtered

Every `GET /uoms` carries a `counts` block, so the header above a settings table can be rendered
from the same response that fills the table:

```json
"counts": { "total": 27, "active": 24, "disabled": 3, "categories": 6 }
```

`categories` is how many **distinct** categories the master actually uses, not how many the system
offers. An org holding only Nos, Kg and Reel reports `3`; it never reports `10` just because ten
categories exist. Read it as "this master spans 6 kinds of measurement".

The one rule to internalise: **these counts honour `search` and ignore every other filter.** They
are not narrowed by `status` or by `category`, because those are the very filters they label — a
count narrowed by the current selection could only ever report that selection back, and a
"Disabled (3)" label that reads "Disabled (0)" the moment you click "Active" is one you can never
click your way out of. `limit` and `offset` are ignored too: the counts describe the master, not the
page.

So expect `counts.total` and `pagination.total` to disagree whenever a status or category filter is
on. Neither number is wrong: `pagination.total` is how many rows match what you asked for,
`counts.total` is how many there are to ask for. With `?status=active` against the example above you
would see `pagination.total: 24` beside `counts.total: 27`. Use `pagination.total` for "showing
1–50 of N" and the `counts` fields for the header; never substitute one for the other.

---

## 7. Worked flow: seeding a new org's master

An org starts with an empty master — there is no default set — so the settings screen's empty state
is the first thing a user meets. A reasonable opening set for an electronics manufacturer, with the
codes each name produces:

```
POST /uoms  { "name": "Nos",     "symbol": "nos", "category": "quantity"  }  -> uom-nos
POST /uoms  { "name": "Panel",   "symbol": "pnl", "category": "quantity"  }  -> uom-panel
POST /uoms  { "name": "Kg",      "symbol": "kg",  "category": "weight"    }  -> uom-kg
POST /uoms  { "name": "Metre",   "symbol": "m",   "category": "length"    }  -> uom-metre
POST /uoms  { "name": "Sq. Dm",  "symbol": "sqdm","category": "area"      }  -> uom-sq-dm
POST /uoms  { "name": "Hours",   "symbol": "hr",  "category": "time"      }  -> uom-hours
POST /uoms  { "name": "Reel",    "symbol": "rl",  "category": "packaging" }  -> uom-reel
POST /uoms  { "name": "Tray",    "symbol": "try", "category": "packaging" }  -> uom-tray
```

Offer that as a one-click "add the common units" action rather than making the user type eight
rows, but send them as eight separate requests and report failures per row: there is no bulk
endpoint, and a `409` on one unit must not discard the other seven.

Then the picker, on any quantity field:

```
GET /uoms?status=active&category=quantity&limit=200
```

Render `name` as the label and `symbol` as the suffix next to the number input. Store the `code`.

---

## 8. Error reference

| Status | `code` | When | What the UI should do |
|---|---|---|---|
| 400 | `BAD_REQUEST` | Validation. The message names the field: an unknown field, a blank or over-long value, an unrecognised `category`, an empty PATCH body, or a name with no letter or digit to build a code from. | Show it against the field named in the message. |
| 400 | `BAD_REQUEST` | `Invalid organization id` — the `{orgId}` in the path is not a uuid. | A routing bug, not user error. |
| 401 | `UNAUTHORIZED` | Missing, expired or invalid access token. | Refresh, then re-auth. |
| 403 | `FORBIDDEN` | `Not a member of this organization`. | Send the user back to their own org. |
| 404 | `UOM_NOT_FOUND` | This org holds no unit with that code (on `GET` or `PATCH`). | "That unit no longer exists" — and note it is genuinely absent, not retired; a retired unit returns `200`. |
| 409 | `UOM_CODE_EXISTS` | The name slugs to a code already taken. | Against the **name** field. See §6.3. |
| 409 | `UOM_NAME_EXISTS` | That name is in use, ignoring case. | Against the name field. |
| 409 | `UOM_SYMBOL_EXISTS` | That symbol is in use, exactly. | Against the symbol field. |
| 500 | `INTERNAL_SERVER_ERROR` | Usually migration `0102` not applied in this environment. | Check that before filing a bug. |

`UOM_DISABLED` (409) also exists in the backend but **no endpoint here returns it**. It is the
error the shared `resolveUsable` gate will raise when another feature tries to put a retired unit
on a line, so you will first meet it on an order or receipt form, not on this screen.

---

## 9. Behaviours that look like bugs and are not

- **The code does not match the name.** Correct — see §6.2. The unit was renamed after creation.
- **Two long names collide.** The slug is capped at 48 characters, so two names that differ only
  after character 48 produce the same code and the second is a `409`.
- **`Metre` and `Mètre` collide.** Accents are folded before slugging, deliberately, so one org
  cannot hold both as separate units.
- **A disabled unit still resolves by code.** Required: a document printed last March names it.
- **The list shows disabled units.** No default filter — §6.5.
- **`counts.total` disagrees with `pagination.total`.** Expected whenever a `status` or `category`
  filter is on: the counts ignore those two filters by design — §6.8.
- **`counts.categories` is 6 when there are ten categories.** It counts the ones this org's master
  actually uses, not the ones it could use — §6.8.
- **`createdByMembership.name` is null while `id` is set.** The user never set a full name. Key off
  `id`.
- **`createdByMembership` is null entirely.** The membership was removed; the FK is `set null`
  precisely so losing the person cannot lose the unit.
- **Searching `%` returns few rows.** LIKE metacharacters are escaped, so it matches a literal `%`.
- **Any member can retire a unit.** No permission gate yet — see the caveats at the top.

---

## 10. Not built yet

In rough order of how much it blocks you:

1. **Nothing references the master.** `order_items.unit` and `invoice_items.unit` are still free
   text; `inward_items.unit` is still the old `unit_of_measure` enum. The sequence to change that
   is: add a nullable `uom_id` plus a composite FK against `uq_uoms_id_org`, run a script that
   seeds each org's master from the units already stored against it and backfills, then make the
   column required and drop the old one. Until step one lands, no line endpoint accepts a unit id.
2. **No usage counts.** There is no `GET /uoms/{code}/usage`, because with no foreign keys there is
   nothing to count. It becomes possible — and cheap — as soon as step 1 lands, and it is what the
   retire dialog in §6.4 needs.
3. **No permission keys.** §top.
4. **No conversion factors.** `category` says two units measure the same dimension; it does not say
   that 1 reel is 5000 pieces. Conversions are a separate table with a pair of units and a ratio,
   and nothing in this feature pretends to do the arithmetic.
5. **No decimal precision, and every quantity column is still `integer`.** A precision field was
   deliberately left out rather than shipped as a promise the database cannot keep; it belongs in
   the change that makes those columns `numeric`.
6. **No bulk create, and no platform-level starter set.** Each org seeds its own master, one
   request per unit.
7. **No audit rows.** Mutations are logged (structured, with `orgId` and `uomCode`) but there is no
   general `audit_log` table in this schema yet, so there is no history endpoint to show a user who
   changed a unit and when.
