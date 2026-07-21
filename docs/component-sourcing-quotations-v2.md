# Component Sourcing — v2

This document has two parts, deliberately separated so nobody mistakes a proposal for
shipped code:

- **Part A — What's built today.** The authoritative description of the component-sourcing
  feature as it currently exists in `xor-v2` (`src/features/component-sourcing/`, plus the
  `bom`, `uploads`, and `mpn` features it leans on). Kept in sync with the code — if this
  section and the code disagree, the code wins and this doc is the bug.
- **Part B — Proposed quotation design.** The forward-looking design for a first-class,
  project-level **quotation** entity. **None of Part B is implemented yet** — there are no
  quotation tables, endpoints, or generation engine in the codebase. It is shaped by two
  inputs: the **v1** quotation engine in `platform-backend-v2` (see
  `Downloads/component-sourcing.md` for the full v1 context) and the **XOR Customer Portal**
  SPA (`XOR Customer Portal.html`), which is what the customer is meant to see in v2.

> Status of Part B: **proposal**. Items marked _(confirm)_ are inferred from the portal /
> v1 and worth a sign-off before building.

---

# Part A — What's built today

## A0. The flow that exists

```
upload BOM file ──► (deterministic parse) ──► review/edit BOM ──► create project (links BOM files)
   POST /uploads/:fileType              PATCH /bom-files/:id        POST /component-sourcing/projects
```

The parse is **deterministic**, not AI: on upload, `extractBom` (`bom.parser.ts`) reads the
`.csv`/`.xlsx` into a grid, locates the header row by matching known column aliases (MPN + Qty
anchors), and projects the data rows onto those columns. The result is stored in
`bom_files.extracted_bom`. (A bad/unparseable file throws `422` before anything is stored.)

Everything stops at **project creation**. There is no quotation generation, no order, no
payment, and no fulfilment in the codebase yet — those are future work (Part B and beyond).

## A1. Auth & multi-tenancy

Every component-sourcing route is **org-scoped**, not user-scoped. The versioned router mounts
feature routers under `/api/v1/orgs/:orgId/*` (`src/routes/index.ts`), and each request runs
the chain **`authenticate` → `loadMembership`**:

- `authenticate` requires a valid AWS Cognito **access token** (bearer).
- `loadMembership` resolves the caller's membership **in the `:orgId` from the path** and
  attaches `req.membership` (`{ membershipId, orgId, role }`); the role is one of
  `member` / `admin` / `owner`.

So identity is resolved **server-side per request from the caller's membership** — never from
the token payload — and tenant data is scoped by `org_id`, not by an `owner_user_id`. (The
`mpn` lookup is the one authenticated-but-not-org-scoped route: it hits a shared catalog, not
tenant data.)

## A2. Endpoints (implemented)

All under `/api/v1`, all documented in Swagger (`GET /docs`) from the Zod schemas.

| Method & path | Feature | Purpose |
|---|---|---|
| `POST /orgs/:orgId/uploads/:fileType` | uploads | Multipart upload (field `files`); for BOMs this creates a `bom_files` row → `201` |
| `DELETE /orgs/:orgId/uploads/:fileType` | uploads | Remove uploaded files |
| `GET /orgs/:orgId/bom-files/:id` | bom | BOM file details + `extractedBom` (deterministic parse) + `updatedBom`, with a short-lived presigned S3 URL |
| `PATCH /orgs/:orgId/bom-files/:id` | bom | Save the client-edited BOM into `updated_bom` `{ updatedBom: object[] }` |
| `POST /orgs/:orgId/component-sourcing/projects` | component-sourcing | **Create a project** from one or more uploaded BOMs → `201 Project` |
| `GET /orgs/:orgId/component-sourcing/projects/:id` | component-sourcing | Fetch one project the org owns → `200 Project` |
| `POST /mpn/lookup` | mpn | Batch MPN existence check against the shared catalog `{ mpns: string[] }` (≤500) → map keyed by uppercased MPN |

Notable guards, straight from the code:

- **Create project** (`component-sourcing.repository.ts`): the project row is inserted, then
  the BOMs are claimed by an `UPDATE … WHERE id IN (…) AND org_id = … AND project_id IS NULL`
  in the **same transaction**. If the number of rows claimed ≠ the number of (distinct) ids
  asked for, the whole thing rolls back with `409 BOM_NOT_LINKABLE` — this atomically enforces
  that every BOM exists, belongs to this org, and isn't already attached to another project
  (no TOCTOU race).
- **Get project**: scoped by `(id, org_id)` — a project from another org reads as `404`.

## A3. Data model (implemented)

Only two tables are specific to this feature. They reference the shared **identity** tables
(`organizations`, `memberships`, `users`) — component sourcing does **not** own a `users`
table.

### `cs_projects` (`src/db/schema/projects.ts`)

A component-sourcing project created from a BOM. Flat, queryable fields are columns; the
conditional/polymorphic groups (`certification`, `production`, `alternate`) are stored as
**jsonb** and validated by Zod at the boundary (`component-sourcing.schema.ts`).

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK, default `gen_random_uuid()` | |
| org_id | uuid | NOT NULL, FK → organizations.id (cascade) | tenant scope |
| created_by_membership_id | uuid | FK → memberships.id (set null) | who created it |
| name | text | NOT NULL | |
| boards_count | integer | NOT NULL | |
| description | text | | |
| preferred_payment_terms | smallint | NOT NULL, default 100 | 50 \| 75 \| 100 (% upfront) |
| certification | jsonb | NOT NULL | `{ required }` discriminated group |
| production | jsonb | NOT NULL | `{ stage, … }` discriminated group |
| alternate | jsonb | NOT NULL | `{ acceptable, … }` discriminated group |
| created_at, updated_at | timestamptz | NOT NULL, default `now()` | |
| _indexes_ | | idx(org_id) | |

### `bom_files` (`src/db/schema/bom.ts`)

Metadata for a BOM file uploaded for an org; the bytes live in S3. Parsed BOM data is stored
as jsonb (no per-line component table exists yet).

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK, default `gen_random_uuid()` | |
| org_id | uuid | NOT NULL, FK → organizations.id (cascade) | tenant scope |
| project_id | uuid | FK → cs_projects.id (set null) | **null until linked**; the BOM↔project link lives here |
| uploaded_by_membership_id | uuid | FK → memberships.id (set null) | |
| filename | text | NOT NULL | original file name |
| filetype | text | NOT NULL | MIME content type |
| filelocation | text | NOT NULL | S3 URL |
| filekey | text | NOT NULL, UNIQUE | S3 object key |
| extracted_bom | jsonb | | the deterministic parser's original output (set once, immutable) |
| updated_bom | jsonb | | the user-edited BOM (null until edited) |
| created_at, updated_at | timestamptz | NOT NULL, default `now()` | |
| _indexes_ | | idx(org_id); idx(project_id) | |

**The FK is the single source of truth for the BOM↔project link** — `bom_files.project_id` —
so many BOMs map to one project, and there's no manual two-way pointer to drift (this is a
deliberate fix of a v1 problem; see Part B).

## A4. Creating a project — the conditional groups

`POST …/projects` body (`component-sourcing.schema.ts`, `createProjectSchema`). The three
conditional groups are Zod **discriminated unions**, so illegal combinations don't type-check
and don't validate; the same sub-schemas are reused by the response schema so the documented
response can't drift from what was stored.

| Field | Shape | Notes |
|---|---|---|
| `name` | string, 1–200 | |
| `boardsCount` | positive int | |
| `description` | string, optional | |
| `bomFileIds` | uuid[], **1–5** | already-uploaded BOMs to attach; each must be in this org and unlinked |
| `preferredPaymentTerms` | `50 \| 75 \| 100` | default **100** |
| `certification` | `{ required: false }` **or** `{ required: true, type: string[] (≥1) }` | default `{ required: false }` |
| `production` | `{ stage: 'ongoing', targetCost: { amount, currency: 'INR'\|'USD' }, annualVolume }` **or** `{ stage: 'new_project', annualVolumeProjection }` | required |
| `alternate` | `{ acceptable: false }` **or** `{ acceptable: true, suggestion: 'by_customer'\|'by_elecbits' }` | default `{ acceptable: true, suggestion: 'by_elecbits' }` |

The response (`Project`, `projectSchema` → `component-sourcing.types.ts`) echoes these plus
`id`, `orgId`, `createdByMembershipId`, timestamps. Row → DTO mapping is the pure `toProject`
in `component-sourcing.dto.ts`.

---

# Part B — Proposed quotation design (NOT built)

> **Everything below is a proposal.** No quotation table, endpoint, or engine exists in the
> codebase. This section captures the intended v2 shape so it can be signed off and built.

## B0. v1 → v2, in one screen

**v1 (`platform-backend-v2`, MongoDB — see `Downloads/component-sourcing.md`):** quoting is
**per-component and synchronous**. A request fans out to distributor REST APIs in a
`Promise.all` — **Mouser, DigiKey, Element14** active; Arrow/LCSC/Octopart wired but off —
attaches import duty (BCD/SWS/IGST) from a Bedrock "duty agent" + a `tariff_rates` lookup,
picks a price-optimal and a lead-time-optimal quote (`getOptimalQuotations`), and writes a
`Pricing` doc tying a component to its `ApiQuotation` / `VendorQuotation` / `UDP` quotes. The
caller sees the raw per-supplier quotes.

**v2 (what the portal implies):** the **quotation is a first-class, project-level entity** with
a lifecycle. The customer never sees Mouser/DigiKey rows — they see **one consolidated quote**
offering a few **sourcing options** (Best Price / Fast Delivery / Optimal), each with line
pricing, lead time, component **coverage**, and totals (subtotal → platform fee → GST → grand
total), a **validity date**, suggested **alternates**, and actions **Approve** or **Request
Revision**. The distributor APIs from v1 become the *internal sources* the generation engine
aggregates — not the customer-facing surface.

| | v1 | v2 (proposed) |
|---|---|---|
| Scope | per component | per **project** (whole BOM), revisable |
| Shape | raw `ApiQuotation`/`VendorQuotation`/`UDP` | consolidated **quotation** with **options** + **lines** |
| Sourcing choices | one price-optimal + one lead-time-optimal | **Best Price / Fast Delivery / Optimal** (customer picks) |
| Lifecycle | none (just data) | **draft → quote_ready → approved → …** |
| Customer actions | — | **approve**, **request revision**, **download** |
| Distributor APIs | the response | an **internal source** of the engine |
| Alternates | ad-hoc | first-class: suggested, customer accept/reject |
| Totals | line prices | subtotal · **platform fee** · GST · **grand total**, **valid until** |

## B1. What the customer sees (evidence from the portal)

Pulled from `XOR Customer Portal.html`:

- **Stage pill:** `Draft`, `Quote Ready` (amber), `Active`, … `In Production`, `In Transit`,
  `Delivered`, `Closed`. A quotation-awaiting-approval banner drives an **Approve Quote** button.
- **Sourcing options:** `qSelectedTitle: { best:'Best Price', fast:'Fast Delivery', optimal:… }`,
  e.g. _"200 kits · Best Price · 73 / 76 components covered"_ → each option has a strategy, a
  **coverage** (covered / total), and its own totals + lead time. One is **Recommended/best**.
- **Per-line fields:** `Qty`, `Unit Price`, `Total`, `Lead Time` (e.g. "3–4 wks"),
  `Target Cost / Unit`.
- **Totals:** `Subtotal`, `Platform Fee` (_"XOR processing & CAM review"_, can be `Free`),
  `Grand Total` _(incl. taxes / GST)_, and **"Quote valid until 09 Jul 2026"**.
- **Alternates:** _"We suggest alternates where required"_, _"Review 2 alternate parts"_,
  `altAccept: ['Yes','No']` → the customer accepts/rejects suggested substitutions.
- **Actions:** **Approve Quote**, **Request Revision**, **Download** (PO / quote PDF).
- **Manual step:** _"manually checked before quote finalisation"_, _"CAM review"_ → a human
  gate exists between generation and Quote Ready.

**Hidden from the customer** (internal only): distributor identities, raw per-supplier quotes,
margins/markup, duty (BCD/SWS/IGST) breakdown.

## B2. The proposed v2 flow

```
project (Part A) ──► [line-item validation]
                          │  "XOR validates your BOM line items"
                          ▼
              GENERATE QUOTATION  (async engine)
   aggregates internal sources: distributor APIs (Mouser/DigiKey/Element14, later Arrow/LCSC),
   vendor quotes, UDP pricing → builds options (Best Price / Fast / Optimal),
   flags uncovered lines + suggests alternates, applies platform fee + duty + GST
                          │  status: draft ─► generating
                          ▼
              CAM / manual review (internal gate)
                          │  status: ─► quote_ready   (valid_until set)
                          ▼
   CUSTOMER: review alternates (accept/reject) · pick a sourcing option · Approve
                          │            └─► Request Revision ─► new draft (v+1)
                          ▼
              APPROVED ──► order / production ──► … ──► delivered
```

## B3. Two distinct lifecycles

The portal shows a **project** lifecycle; the **quotation record** would need its own internal
status. They're related but not the same — the quotation is the artifact that gates the
project's stage transitions.

### B3A. Project lifecycle — _portal-evidenced_

From the portal's project status filter-map:

```js
fmap = {
  'Draft':       ['Draft'],
  'Quote Ready': ['Quote Ready'],
  'Active':      ['In Production', 'Out for Delivery', 'Active Project'],
  'Delivered':   ['Delivered'],
};
```

> **Draft → Quote Ready → Active** (In Production · Out for Delivery · Active Project) **→ Delivered**

The **quotation** would gate two transitions: **Draft → Quote Ready** (a quotation exists and
is CAM-reviewed) and **Quote Ready → Active** (the customer approves it).

### B3B. Quotation record status — _design-only, not a portal label_

A proposed `cs_quotations.status`. Only `draft`, `quote_ready`, and `approved` correspond to
something the customer sees (via the project stage); the rest are backend-only.

| status | in the portal? | meaning | who moves it |
|---|---|---|---|
| `draft` | ~ (project "Draft") | created, not yet generated | system |
| `generating` | ✗ design-only | engine is aggregating sources | system (async) |
| `quote_ready` | ✓ ("Quote Ready") | generated + CAM-reviewed; awaiting customer | system/admin |
| `revision_requested` | ~ ("Request Revision") | customer asked for changes → new `draft` (v+1) | customer |
| `approved` | ~ ("Approve Quote" → "Active") | customer approved an option | customer |
| `expired` | ✗ design-only | `valid_until` passed without approval | system |
| `superseded` | ✗ design-only | replaced by a newer revision | system |

Legend: **✓** explicit portal label · **~** implied by a portal stage/action · **✗** backend-only.

Only one **active** quotation per project at a time; older revisions become `superseded`
(version increments).

## B4. Proposed data model

New tables, following the house naming (`cs_` prefix, org-scoped like `cs_projects`). These
reference `cs_projects` + `organizations`/`memberships` (**org-scoped, not user-scoped**, to
match Part A). Pricing/sourcing **outputs** live here; `bom_files` keeps the raw + edited BOM
jsonb it already has.

### `cs_quotations` — _proposed; the quotation header_

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| project_id | uuid | NOT NULL, FK → cs_projects.id | |
| org_id | uuid | NOT NULL, FK → organizations.id | tenant scope |
| quote_number | text | NOT NULL, UNIQUE | public, e.g. Q-2026-0142 |
| version | integer | NOT NULL, default 1 | revision number |
| status | varchar(24) | NOT NULL | see B3B |
| strategy | varchar(16) | | best_price \| fast_delivery \| optimal (chosen option) |
| components_covered / components_total | integer | | e.g. 73 / 76 |
| currency | text | NOT NULL, default 'INR' | |
| subtotal, platform_fee, tax_total, grand_total | numeric | | platform_fee may be 0; tax_total is GST |
| lead_time_days | integer | | representative BOM lead time |
| valid_until | timestamptz | | quote validity date |
| revision_note | text | | customer note on Request Revision |
| generated_at, approved_at | timestamptz | | |
| created_at, updated_at | timestamptz | NOT NULL, default `now()` | |
| _indexes_ | | UNIQUE(project_id, version); idx(project_id); idx(org_id) | |

### `cs_quotation_lines` — _proposed; per-component quote result_

| Column | Type | Constraints | Notes |
|---|---|---|---|
| id | uuid | PK | |
| quotation_id | uuid | NOT NULL, FK → cs_quotations.id | |
| mpn | text | NOT NULL | the line's part number |
| quantity | integer | NOT NULL | |
| unit_price, line_total | numeric | | |
| lead_time | integer | | days |
| bcd, igst | numeric | | duty %, **internal** (v1 defaults: BCD 10, IGST 18, SWS 10) |
| status | varchar(16) | NOT NULL | covered \| alternate \| uncovered |
| selected | boolean | | |
| is_alternate | boolean | NOT NULL, default false | |
| alternate_of_mpn | text | | |
| alternate_accepted | boolean | | customer decision; null = undecided |
| source | varchar(24) | | **internal only**: mouser \| digikey \| element14 \| vendor \| udp |
| source_ref | text | | **internal only** |
| created_at, updated_at | timestamptz | NOT NULL, default `now()` | |
| _indexes_ | | idx(quotation_id) | |

Notes:
- **Where BOM lines live:** today they're jsonb in `bom_files.updated_bom` (Part A). A quotation
  line references its MPN/qty; if/when a normalized `cs_bom_lines` table lands, add an FK
  `bom_line_id` and drop the denormalized `mpn`/`quantity`. _(confirm the line-item store.)_
- **All three options at once:** `strategy` folds the chosen option into the header. To let the
  customer compare Best Price / Fast / Optimal before approving, promote it to a
  `cs_quotation_options` table between header and lines; `approve { optionId }` then targets that
  table instead of setting `strategy`.
- **Customer-safe serialization:** strip `source` / `source_ref` and any margin/duty internals
  before returning to the customer (see B7).
- **Raw offers:** each supplier's un-collapsed quote lands in an internal `cs_component_offers`
  table (mpn × supplier), server-side only — the v2 analog of v1's `ApiQuotation`. Columns and
  the field-by-field mapping from the distributor responses are in **B9**.

## B5. Proposed API endpoints

Under `/api/v1/orgs/:orgId/component-sourcing`, authenticated, org-scoped (same chain as
Part A). **Customer-facing:**

| Method & path | Purpose |
|---|---|
| `POST /projects/:projectId/quotations` | **Generate** a quotation (async) → `202 { quotationId, status:'generating' }` |
| `GET /projects/:projectId/quotations` | List quotations (revisions) — summaries |
| `GET /projects/:projectId/quotations/:quotationId` | Full quotation: options[] + lines[] + totals (customer-safe) |
| `GET /projects/:projectId/quotation` | Convenience: the current active quotation |
| `PATCH /projects/:projectId/quotations/:quotationId/alternates` | Accept/reject alternates `{ decisions: [{ lineId, accept }] }` |
| `POST /projects/:projectId/quotations/:quotationId/approve` | Approve `{ optionId }` → `status:'approved'` |
| `POST /projects/:projectId/quotations/:quotationId/request-revision` | `{ note }` → `revision_requested`; spawns a new `draft` (v+1) |
| `GET /projects/:projectId/quotations/:quotationId/pdf` | Download the quote PDF (signed URL) |

**Guards:** `approve` only from `quote_ready`; `approve` requires all `uncovered`/undecided
alternates resolved _(confirm)_; a quotation past `valid_until` is `expired` and rejects
approval (`409`).

**Generation / admin (internal, XOR-admin role):**

| Method & path | Purpose |
|---|---|
| `POST /admin/quotations/:quotationId/regenerate` | Re-run the engine (fresh distributor pulls) |
| `POST /admin/quotations/:quotationId/finalize` | CAM review done → `quote_ready` (+ `valid_until`) |
| `PATCH /admin/quotations/:quotationId/lines/:lineId` | Manual override (price, alternate, coverage) |

The `202` + async model is deliberate: distributor fan-out + CAM review take time, so
generation is a background job, not a blocking request (the portal's "Quote Ready" state
exists precisely because it's not instantaneous).

## B6. The generation engine (internal)

A background worker, one quotation at a time:

1. **Read inputs** from the project's BOM (`bom_files.updated_bom` — mpn, qty, target cost, …),
   scaled by `boards_count`.
2. **Fan out to sources** — the v1 distributor clients (**Mouser / DigiKey / Element14** first;
   Arrow / LCSC later) plus vendor quotes + UDP pricing, each behind an interface (stub-able).
   Persist raw offers internally (optional `cs_component_offers`). Attach **duty** per line
   (v1's Bedrock duty agent + `tariff_rates` lookup, fallback BCD 10 / SWS 10 / IGST 18).
3. **Build options:** compute `best_price`, `fast_delivery`, and `optimal` selections across the
   offers; mark one **recommended**. Record **coverage** (covered / total).
4. **Alternates:** for uncovered/expensive lines, suggest an alternate part (`is_alternate`,
   `alternate_of_mpn`) for the customer to accept/reject.
5. **Pricing math:** per line unit price → line total; per option roll up subtotal, add
   **platform fee**, **duty (BCD/SWS/IGST)** and **GST**, produce grand total (internal duty
   breakdown stays server-side).
6. **Persist + advance:** write options/lines, set `generated_at`, move `generating →` (await
   CAM) `→ quote_ready`, stamp `valid_until` (portal shows ~a week out).

This retires the concrete v1 pain points documented in `Downloads/component-sourcing.md` §14:
no synchronous per-component blocking (v1 #8, sequential loop), a real status/quote entity
instead of scattered `Pricing` docs, vendor quotes actually returned (v1 #11, the missing
`return` in `getVendorQuotationsForComponent`), no mutate-and-save of a shared quote doc
(v1 #9), and quoting is an explicit engine step rather than the commented-out call at project
create (v1 #7).

## B7. Customer-safe serialization

The controller/service must project the internal model to a customer view:

- **Include:** option strategy + recommended flag, coverage, per-line
  mpn/designator/qty/unit_price/line_total/lead_time/target_cost/status, alternate suggestion +
  accepted flag, subtotal/platform_fee/tax/grand_total, `valid_until`, `quote_number`,
  `version`, `status`.
- **Exclude:** `source`, `source_ref`, raw supplier offers, margin/markup, duty breakdown.

Follow the DTO pattern already used in Part A (`component-sourcing.dto.ts`): a pure
`toQuotation(row): QuotationDto` mapper so the customer-safe shape can't drift from the schema.

## B8. Open questions (confirm before build)

1. **Line-item store:** keep BOM lines as `bom_files.updated_bom` jsonb, or normalize into a
   `cs_bom_lines` table before wiring quotations? (Affects `cs_quotation_lines` FKs.)
2. **Options:** always generate all three strategies, or only when they differ? Is "Optimal"
   the always-recommended default?
3. **Alternates:** must every alternate be resolved before `approve`, or can the customer
   approve with some lines uncovered (partial fulfilment)?
4. **Platform fee & tax:** fixed %, tiered, or free under a threshold? Is GST computed here or
   by an invoicing service downstream?
5. **Revision:** does `request-revision` re-open the customer's editable BOM (`PATCH
   /bom-files/:id`) for edits then regenerate, or is it a free-text change request to XOR?
6. **PDF:** generated by this service (v1 used Puppeteer HTML→PDF→S3), or a documents service?
7. **Sources for v2 launch:** which distributor APIs ship first (Mouser + DigiKey?), and do
   vendor/UDP quotes land in v2.0 or later?
8. **Roles:** approve/revision are customer actions; regenerate/finalize/override are
   internal — confirm the role split against the membership roles already in `xor-v2`
   (`member` / `admin` / `owner`), and how an XOR-staff/platform actor is modelled (the
   current roles are per-org, so a cross-org "XOR admin" isn't expressible yet).

## B9. Distributor API reference & DB mapping (from v1)

The engine's sources are the v1 distributor clients (`platform-backend-v2/src/apis/bom/*.api.ts`,
branch `merging-production`). **Three are live: Mouser, DigiKey, Element14**; Arrow/LCSC/Octopart
are wired but off. This section is the concrete request/response shape of each and how it fills
the DB — the reference the engine (B6) needs.

### B9.1 Call pattern (identical for all three)

Each client exposes three functions:

- `fetch<Svc>Api(mpn, qty, dutyData)` — the HTTP call, normalized to the common `FetchApiReponse`.
- `getApiQuoteFromValidPricing(mpn, qty, dutyData)` — a **15-day cache**: reuse the previous
  `Pricing`'s offer for this supplier, re-pricing from the stored raw price-breaks for the new qty.
- `get<Svc>ApiQuotation(mpn, qty, dutyData)` — try the cache, else fetch fresh, then persist an
  `ApiQuotation`.

`qty` is always `bom_line.quantity × project.boards_count`. Price is picked by walking the
supplier's **quantity price-breaks** and taking the bracket that contains `qty` (fallback: the
largest break). Then a **hardcoded 5% markup**: `priceWithMarkup = price + round(price × 0.05)`.

### B9.2 Per-supplier request / response

| | **Mouser** | **DigiKey** | **Element14 (Farnell)** |
|---|---|---|---|
| Endpoint | `POST api.mouser.com/api/v2/search/partnumber?apiKey=` | `GET api.digikey.com/Search/v3/Products/{mpn}` | `GET api.element14.com/catalog/products?term=manuPartNum:{mpn}&storeInfo.id=in.element14.com&…&callinfo.apiKey=` |
| Auth | `apiKey` query param | **OAuth Bearer** + `X-DIGIKEY-Client-Id`, locale `IN`/`en`/`INR`; on `401` refresh via `tokenService` and retry once | `apiKey` query param |
| Request body | `{ SearchByPartRequest: { mouserPartNumber } }` | — (MPN in path) | — (MPN in query) |
| Price breaks | `PriceBreaks[{ Quantity, Price:"₹1.23", Currency }]` | `StandardPricing[{ BreakQuantity, UnitPrice, TotalPrice }]` | `prices[{ from, to, cost }]` |
| Lead time | `LeadTime:"12 Days"` → `\d+` (days) | `ManufacturerLeadWeeks` → **× 7** (days) | `stock.leastLeadTime` (days) |
| Stock / MOQ | `AvailabilityInStock` / `Min` | `QuantityAvailable` / `MinimumOrderQuantity` | `stock.level` / `translatedMinimumOrderQuality` |
| MPN match | exact or dash-insensitive (`checkDash`) | trusts the path lookup | exact or dash-insensitive |
| Datasheet / RoHS | `DataSheetUrl` / `ROHSStatus` | `PrimaryDatasheet` / `RoHSStatus` | `datasheets[0].url` / `rohsStatusCode` (`"YES"`) |
| Extra metadata | — | **rich** — `Manufacturer`, `StandardPackage`, `Parameters`, `Category`, `ProductUrl`, `DetailedDescription`, `HTSUSCode`, … | — |

### B9.3 The normalized contract (`FetchApiReponse`)

Every client returns this shape (`bom.api.utils.ts`):

```
service, error, message, leadTime, pricePerPiece,
markupPrice{percentage,value}, priceWithMarkup, unitPrice (= price × qty),
moq, datasheet, rohsStatus, availableQuantity,
originalPricing,            // raw price-breaks, kept for the 15-day re-pricing cache
component,                  // DigiKey only — the metadata block above
bcd{%,value}, sws{%,value}, igst{%,value}   // duty, see B10
```

### B9.4 What v1 writes, and the v2 target

| v1 write | Shape / where | v2 target |
|---|---|---|
| **`ApiQuotation`** (one per supplier per quote) | `service, pricePerPiece, priceWithMarkup, markupPrice, leadTime, availibility{status,message}, availableQuantity, datasheet, rohsStatus, originalPricing, bcd, sws` | one **`cs_component_offers`** row |
| **`Component`** (global, `mpn` lowercased) | rich metadata — **populated only by DigiKey** (`updateComponentData`); also `customDuty` cache + `pricings[]` | enrich the shared **MPN/components catalog** |
| **`Pricing`** (per component × project × qty) | `quotations[]`, `optimalQuotation{price,leadTime}`, `selectedQuotation` (= price-optimal), `project`, `client` | the chosen offer → a **`cs_quotation_lines`** row; option roll-ups → `cs_quotations` |

**Optimal pick** (`getOptimalQuotations`): among offers with `availibility.status === true`,
`priceOptimal = min(priceWithMarkup)` and `leadTimeOptimal = min(leadTime)`. These map to the
`best_price` and `fast_delivery` options; `optimal` is a blend (B8-2 open question).

### B9.5 `cs_component_offers` — _proposed; internal raw offer (v2 analog of `ApiQuotation`)_

| Column | Type | Notes |
|---|---|---|
| id | uuid | PK |
| quotation_id | uuid | FK → cs_quotations.id (the generation run this offer belongs to) |
| mpn | text | the part quoted |
| source | varchar(16) | mouser \| digikey \| element14 \| vendor \| udp |
| available | boolean | v1's `availibility.status` |
| message | text | v1's `availibility.message` (e.g. "Not enough quantity available") |
| unit_price | numeric | `pricePerPiece` |
| markup_pct, markup_value | numeric | v1's hardcoded 5% |
| price_with_markup | numeric | comparison key for `best_price` |
| lead_time | integer | days; comparison key for `fast_delivery` |
| moq, available_qty | integer | |
| rohs_status, datasheet | text | |
| bcd_pct, bcd_value, sws_pct, sws_value, igst_pct, igst_value | numeric | duty (B10) — **fix: persist igst, which v1 drops; see below** |
| raw | jsonb | the supplier's original price-breaks (`originalPricing`) for re-pricing |
| created_at | timestamptz | default `now()` |

**Port these fixes (don't carry the v1 bugs):**
- v1's `ApiQuotation` schema has **no `igst` field** — igst is computed but dropped at the offer
  level. Persist all of BCD/SWS/IGST on `cs_component_offers`.
- **Element14 hardcodes `bcd = 0, sws = 0`** (applies only igst). Normalize duty so every offer
  gets the real rates from the duty model (B10), regardless of supplier.
- v1 `getOptimalQuotations` **mutates and `.save()`s** the winning offer doc — a shared side
  effect. In v2 keep offers immutable; record the winner as a ref/flag on the line.

## B10. Duty model (BCD / SWS / IGST)

Imported parts (all three suppliers ship from abroad) attract Indian customs duty on top of the
supplier price. The engine attaches a **`dutyData`** block per component **before** the fan-out,
and each offer carries its duty values.

| Term | Meaning | Base it's charged on |
|---|---|---|
| **HSN code** | Customs classification of the part — **determines every rate below** | — |
| **BCD** — Basic Customs Duty | Core import tax | % of the part value |
| **SWS** — Social Welfare Surcharge | Surcharge on the duty | **10% of the BCD amount** (not the price) |
| **IGST** — Integrated GST | GST on the import (usually 18%); the only one the buyer can reclaim | value **incl. BCD + SWS** |

**Correct cascade** (₹100 part @ BCD 10 / SWS 10 / IGST 18):

```
BCD  = 10% × 100                 = 10
SWS  = 10% × BCD (10)            =  1
IGST = 18% × (100 + 10 + 1)      ≈ 19.98
landed ≈ 130.98
```

**How v1 computes it** (in each client):

```ts
bcd.value  = bcdPercent  × 0.01 × price       // ✓ BCD on price
sws.value  = swsPercent  × 0.01 × bcd.value   // ✓ SWS on BCD (correct)
igst.value = igstPercent × 0.01 × price       // ✗ IGST on price only — understates it
```

So v2 should compute **IGST on `price + BCD + SWS`**, not on price alone (v1 simplification).
Freight/insurance are folded into the base only on the manual **vendor** path, not the
distributor-API path.

**Where the rates come from** (`duty-agent.api.ts`, `duty.service.ts`):

1. `getDutyDataForComponent(component)` — reuse `component.customDuty` if **< 30 days** old.
2. Else `calculateCustomDuty(mpn, component)` → Bedrock **AgentCore** (`DUTY_AGENT_ARN`) or HTTP
   (`POST {DUTY_AGENT_URL}/invocations`), returning
   `{ hsnCode, bcdPercent, swsPercent, igstPercent, confidence, source, reason, warnings }`.
3. Agent disabled or any failure → **fallback BCD 10 / SWS 10 / IGST 18**.

`source` ∈ `llm-inferred | database | manual | fallback` and `confidence` (0–1) tell you how much
to trust a line's duty — an `llm-inferred` HSN at low confidence is a guess worth a CAM check.
Store the resolved `hsn_code` + `confidence` + `source` per line (internal-only), and — like all
duty — **strip them before serving the customer** (B7).

---

_Part A last verified against the code: 2026-07-10. Part B is a proposal. v1 references
(distributor APIs, duty model, DB writes in B9–B10) are from `platform-backend-v2` @
`merging-production` (`src/apis/bom/`, `src/database/models/bom/`), also summarized in
`Downloads/component-sourcing.md`._
