# 33 — Locations (Plant → Bin): frontend integration

**Design, schema and decisions live in** `docs/32-locations-plant-to-bin-hierarchy.md`. This file
holds only what a client needs: the endpoints, the exact request and response shapes, the rules
that decide what the screens may offer, and the errors worth handling by name.

**Status: built and merged.** 28 endpoints, all registered in `/docs.json` (`GET /docs` for the
UI), schema migration `0101_add-plant-to-bin-locations`. Two caveats before you start:

- **Not permission-gated yet.** Every route is behind authentication and org membership, but no
  `checkPermission` has been attached. Today any member of the org may create, edit and retire
  locations. When permissions land, these routes will start returning `403` to members who lack
  the new keys — so render actions from your own role state, and treat a `403` as "not allowed"
  rather than "bug".
- **Confirm the migration is applied** in the environment you point at. `0101` creates every table
  this document describes; against a database that has not had it applied, these endpoints fail as
  `500`.

---

## 1. The model, in one paragraph

An org's geography is one chain, seven levels deep:

```
plant  →  warehouse  →  zone  →  aisle  →  rack  →  shelf  →  bin
(site)    (building)    (area)   (walkway) (bay)    (level)   (the place stock sits)
```

Only two of those are *facilities* (`plants`, `warehouses`); the five below a building are the
*storage grid*. They are one feature in the backend and two routers on the wire, so a client deals
with two base paths. **A plant is org-scoped, not portal-scoped** — a factory is the same factory
whether the org is buying or selling that day — so the identical routers are mounted on both the
customer and the vendor tree, and which one you call is decided by the portal your screen already
lives in, never by the data.

**Levels are skippable and a row names at most one parent.** A floor-stacked bulk area is
warehouse → zone → bin with nothing between. A lone cabinet in a quarantine area is
warehouse → zone → rack. The grid is not a strict seven-level tree, and a UI that insists on one
will be unable to record a real store.

---

## 2. Conventions

| Topic | Rule |
|---|---|
| Base paths | `/api/v1/{portal}/orgs/{orgId}/facilities/...` and `/api/v1/{portal}/orgs/{orgId}/storage/...`, where `{portal}` is `customer` or `vendor` and `{orgId}` is the caller's own org. |
| Why `/storage` is not under `/facilities` | A zone is addressed by its own id, not by a path through its building (`/storage/zones/{id}`, never `/facilities/warehouses/{id}/zones/{id}`). Nesting the path would have implied a hierarchy the ids do not need. |
| Auth | `Authorization: Bearer <access token>`. The membership for `{orgId}` is resolved server-side per request; a non-member gets `403` (`FORBIDDEN`, "Not a member of this organization"). |
| Responses | The object itself, unwrapped — `{ "id": …, "name": … }`, not `{ "data": … }`. |
| Lists | `{ <things>: [...], "pagination": { "total", "limit", "offset" } }`, keyed by the plural noun (`plants`, `warehouses`, `zones`, `aisles`, `racks`, `shelves`, `bins`). `limit` 1–100, default 20; `offset` default 0. |
| Ordering | Newest first (`createdAt` descending, `id` as tiebreak). `?sort=asc` flips it. There is no sort-by-code or sort-by-name — see §8. |
| Creates | `201` with the created row, fully resolved (joined names and address included). |
| Updates | `PATCH` only, `200` with the updated row. **At least one field is required**; an empty body is a `400`, not a silent no-op. |
| Deletes | **There are none.** `status: "disabled"` is retirement, at every level. See §6.3. |
| Unknown fields | Every body is `.strict()`. A typo'd or stale field name is a `400`, not silently ignored. |
| Time | ISO 8601 UTC strings. |
| Errors | `{ "error": { "message", "code" }, "requestId" }`. §9 lists the codes. |

---

## 3. The endpoint map

`{orgId}` and the `{portal}` prefix are omitted below; every path is relative to
`/api/v1/{portal}/orgs/{orgId}`.

### Facilities — 8 endpoints

| # | Method | Path | Body → Returns |
|---|---|---|---|
| F1 | POST | `/facilities/plants` | `CreatePlant` → `Plant` (**201**) |
| F2 | GET | `/facilities/plants` | → `PlantList` |
| F3 | GET | `/facilities/plants/{id}` | → `Plant` |
| F4 | PATCH | `/facilities/plants/{id}` | `UpdatePlant` → `Plant` |
| F5 | POST | `/facilities/warehouses` | `CreateWarehouse` → `Warehouse` (**201**) |
| F6 | GET | `/facilities/warehouses` | → `WarehouseList` |
| F7 | GET | `/facilities/warehouses/{id}` | → `Warehouse` |
| F8 | PATCH | `/facilities/warehouses/{id}` | `UpdateWarehouse` → `Warehouse` |

### Storage grid — 20 endpoints, the same four at each level

| Method | Path | Body → Returns |
|---|---|---|
| POST | `/storage/{level}` | `Create<Level>` → `<Level>` (**201**) |
| GET | `/storage/{level}` | → `<Level>List` |
| GET | `/storage/{level}/{id}` | → `<Level>` |
| PATCH | `/storage/{level}/{id}` | `Update<Level>` → `<Level>` |

`{level}` ∈ `zones` · `aisles` · `racks` · `shelves` · `bins`.

### Endpoints you will need alongside these

| Purpose | Call | Note |
|---|---|---|
| Create the address a site stands at | `POST /addresses` | Send `"type": "facility"`. It defaults to `"shipping"` if omitted, which is wrong for a site. Unlike the routes above, the address endpoints *are* permission-gated (`address:create`, `address:view`). |
| List addresses to pick from | `GET /addresses?type=facility` | |
| List members for the manager picker | `GET /members` | Returns `membershipId` — that is what `managerMembershipId` takes. **Portal-scoped:** this roster shows memberships on the portal you called, while the facilities API accepts any membership in the org. A colleague who holds only the other portal's membership is a valid manager but will not appear in this list. |

---

## 4. Response types

Copy these, or generate them from `/docs.json` — the components are `Plant`, `PlantSummary`,
`PlantList`, `Warehouse`, `WarehouseList`, `Zone`, `ZoneList`, `Aisle`, `AisleList`, `Rack`,
`RackList`, `Shelf`, `ShelfList`, `Bin`, `BinList`, and `Address` (shared with the address
feature — see §6.5).

```ts
type Pagination = { total: number; limit: number; offset: number };

/** 'active' | 'disabled' at every level. Plants, warehouses and storage rows each have
 *  their own enum in the database, so they will diverge — do not collapse them into one. */
type LocationStatus = 'active' | 'disabled';

/** A membership rendered for display. Null when nobody is assigned or the membership was
 *  removed; `name` is separately nullable, because a membership can outlive the user
 *  having set a full name. Key off `id`, never off `name`. */
type MembershipRef = { id: string; name: string | null } | null;

/** The address feature's own shape, reused verbatim (§6.5). */
type Address = {
  id: string;
  type: 'registered' | 'shipping' | 'facility';
  label: string | null;
  companyName: string | null;
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  stateCode: string | null;
  postalCode: string | null;
  country: string | null; // ISO-2
  contactName: string | null;
  contactPhone: string | null;
  details: unknown | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

type Plant = {
  id: string;
  orgId: string;
  plantCode: string; // 'PLT-001' — server-allocated, immutable
  name: string;
  addressId: string | null; // what a PATCH sends
  address: Address | null; // the read-only expansion of it
  timezone: string | null; // IANA name; null = fall back to the org default
  manager: MembershipRef;
  createdByMembership: MembershipRef;
  status: LocationStatus;
  createdAt: string;
  updatedAt: string;
};

/** The list row: a plant plus the count of buildings still in service inside it. */
type PlantSummary = Plant & { activeWarehouseCount: number };
type PlantList = { plants: PlantSummary[]; pagination: Pagination };

type Warehouse = {
  id: string;
  orgId: string;
  warehouseCode: string; // 'WH-002' — unique per ORG, not per plant
  name: string;
  plantId: string | null; // null = offsite (3PL, bonded, rented)
  addressId: string | null;
  address: Address | null;
  manager: MembershipRef;
  createdByMembership: MembershipRef;
  status: LocationStatus;
  createdAt: string;
  updatedAt: string;
};
type WarehouseList = { warehouses: Warehouse[]; pagination: Pagination };

/** What every storage row carries. Note what is NOT here: no manager, no address, and no
 *  warehouse name — resolve `warehouseId` against your own warehouse list (§8). */
type StorageBase = {
  id: string;
  orgId: string;
  warehouseId: string; // the one ancestor that always exists and never changes
  name: string;
  status: LocationStatus;
  createdByMembership: MembershipRef;
  createdAt: string;
  updatedAt: string;
};

type Zone = StorageBase & {
  zoneCode: string; // 'ZN-001'
  isEsdProtected: boolean;
  // Numbers, not the strings a numeric column would hand back — compare them arithmetically.
  minTemperatureC: number | null;
  maxTemperatureC: number | null;
  maxRelativeHumidityPercent: number | null;
};

type Aisle = StorageBase & {
  aisleCode: string; // 'AI-004'
  zoneId: string | null; // null = hangs straight off the building
  traversalSequence: number | null; // walk order, low first
};

type Rack = StorageBase & {
  rackCode: string; // 'RK-012'
  // At most one of these is non-null; both null = it hangs off the building.
  aisleId: string | null;
  zoneId: string | null;
  maxLoadKg: number | null;
};

type Shelf = StorageBase & {
  shelfCode: string; // 'SH-031'
  rackId: string | null;
  aisleId: string | null;
  zoneId: string | null;
  levelNumber: number | null; // counting up from 1 at the bottom
  heightFromFloorMm: number | null;
  maxLoadKg: number | null;
};

type Bin = StorageBase & {
  binCode: string; // 'BIN-108' — what the scanner reads
  shelfId: string | null;
  rackId: string | null;
  aisleId: string | null;
  zoneId: string | null;
  lengthMm: number | null;
  widthMm: number | null;
  heightMm: number | null;
  allowsMixedItems: boolean;
};

type ZoneList = { zones: Zone[]; pagination: Pagination };
type AisleList = { aisles: Aisle[]; pagination: Pagination };
type RackList = { racks: Rack[]; pagination: Pagination };
type ShelfList = { shelves: Shelf[]; pagination: Pagination };
type BinList = { bins: Bin[]; pagination: Pagination };
```

---

## 5. Request bodies

**No code is accepted anywhere.** `plantCode`, `warehouseCode`, `zoneCode`, `aisleCode`,
`rackCode`, `shelfCode` and `binCode` are allocated from the org's own counter inside the
inserting transaction. There is no field to send one in and none to edit it with afterwards, so a
create form must not offer a code input and an edit form must show the code read-only.

### 5.1 Facilities

```ts
type CreatePlant = {
  name: string; // 1–200 chars, required — the ONLY required field
  addressId?: string; // an existing address of this org
  timezone?: string; // IANA name, validated against the platform ('Asia/Kolkata')
  managerMembershipId?: string; // a membership of this org
  warehouseIds?: string[]; // existing UNATTACHED buildings to put on the new site (§6.8)
};

type UpdatePlant = {
  // Every field optional, at least one required. `null` clears the link; omitting
  // the key leaves it untouched. (§6.6)
  name?: string;
  addressId?: string | null;
  timezone?: string | null;
  managerMembershipId?: string | null;
  status?: LocationStatus; // 'disabled' = retire the site
};

type CreateWarehouse = {
  name: string;
  plantId?: string; // omitted = an offsite building, which is legitimate
  addressId?: string; // set it when the building is not at its plant's gate
  managerMembershipId?: string;
};

type UpdateWarehouse = {
  name?: string;
  plantId?: string | null; // a value moves it between sites; null detaches it offsite
  addressId?: string | null;
  managerMembershipId?: string | null;
  status?: LocationStatus;
};
```

**Query parameters.** `GET /facilities/plants` takes `search`, `status`, `sort`, `limit`,
`offset`. `GET /facilities/warehouses` takes those plus `plantId` — which is why there is no
"warehouses of this plant" endpoint. `search` matches the **code or the name**, case-insensitively
and as a substring (a storekeeper types whichever is in front of them); `%` and `_` in the term
match literally. All filters combine.

### 5.2 Storage grid

`warehouseId` is **required on create and absent from every update.** A bin is bolted into a
building; moving it to another one is not an edit, it is a different physical place with its own
label. An edit form must therefore not offer a building picker.

```ts
type CreateZone = {
  warehouseId: string; // required
  name: string;
  isEsdProtected?: boolean; // defaults false
  // Two decimals exactly (a third is rejected, not rounded), −273.15 … 999.99.
  minTemperatureC?: number;
  maxTemperatureC?: number;
  maxRelativeHumidityPercent?: number; // 0 … 100, two decimals
};
type UpdateZone = {
  name?: string;
  isEsdProtected?: boolean;
  minTemperatureC?: number | null; // null = taken off temperature control
  maxTemperatureC?: number | null;
  maxRelativeHumidityPercent?: number | null;
  status?: LocationStatus;
};

type CreateAisle = {
  warehouseId: string;
  zoneId?: string; // omitted = this building is not divided into zones
  name: string;
  traversalSequence?: number; // integer 0 … 100000; sparse by convention (10, 20, 30…)
};
type UpdateAisle = {
  name?: string;
  zoneId?: string | null;
  traversalSequence?: number | null;
  status?: LocationStatus;
};

type CreateRack = {
  warehouseId: string;
  aisleId?: string; // at most ONE ancestor across these two
  zoneId?: string;
  name: string;
  maxLoadKg?: number; // 0.01 … 99999999.99, two decimals
};
type UpdateRack = {
  name?: string;
  aisleId?: string | null; // see §6.2 before building this form
  zoneId?: string | null;
  maxLoadKg?: number | null;
  status?: LocationStatus;
};

type CreateShelf = {
  warehouseId: string;
  rackId?: string; // at most ONE of the three
  aisleId?: string;
  zoneId?: string;
  name: string;
  levelNumber?: number; // integer 1 … 200
  heightFromFloorMm?: number; // integer 0 … 100000
  maxLoadKg?: number;
};
type UpdateShelf = {
  name?: string;
  rackId?: string | null;
  aisleId?: string | null;
  zoneId?: string | null;
  levelNumber?: number | null;
  heightFromFloorMm?: number | null;
  maxLoadKg?: number | null;
  status?: LocationStatus;
};

type CreateBin = {
  warehouseId: string;
  shelfId?: string; // at most ONE of the four
  rackId?: string;
  aisleId?: string;
  zoneId?: string;
  name: string;
  lengthMm?: number; // integer 1 … 100000 (internal clear dimensions)
  widthMm?: number;
  heightMm?: number;
  allowsMixedItems?: boolean; // defaults false
};
type UpdateBin = {
  name?: string;
  shelfId?: string | null;
  rackId?: string | null;
  aisleId?: string | null;
  zoneId?: string | null;
  lengthMm?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  allowsMixedItems?: boolean;
  status?: LocationStatus;
};
```

**Query parameters.** Every storage list takes `search` (code or name), `status`, `warehouseId`,
`sort`, `limit`, `offset`, plus its own ancestor filters: aisles add `zoneId`; racks add `aisleId`
and `zoneId`; shelves add `rackId`, `aisleId`, `zoneId`; bins add `shelfId`, `rackId`, `aisleId`,
`zoneId`. `warehouseId` is optional so an admin export can sweep the whole org, but in practice
every screen passes one.

---

## 6. The seven rules that shape the screens

### 6.1 At most one parent, and levels are skippable

A rack may name an aisle, or a zone, or neither — never two. The same for a shelf (rack / aisle /
zone) and a bin (shelf / rack / aisle / zone). Naming two is a `400` at the boundary, and the
database has the same check behind it.

A parent picker must therefore be **one control that chooses both the level and the row** ("put
this bin on: shelf SH-031 / rack RK-012 / aisle AI-004 / zone ZN-001 / nowhere"), not four
independent dropdowns. Four dropdowns invite the one state the API rejects.

### 6.2 Re-parenting replaces the *whole* parent reference — the one real trap

On `PATCH` of a rack, shelf or bin, **mentioning any ancestor field rewrites all of them.** The
ancestor keys absent from that body are set to `null`.

| You send | Result |
|---|---|
| `{ "name": "Bay 3" }` | Parent untouched — no ancestor key was mentioned. |
| `{ "rackId": "<uuid>" }` on a zone-parented shelf | Now under that rack; `zoneId` and `aisleId` cleared. |
| `{ "zoneId": null }` | **All** ancestors cleared — the row now hangs straight off the building. |
| `{ "rackId": "<uuid>", "zoneId": "<uuid>" }` | `400` — two parents. |

This exists because the at-most-one check rejects the intermediate state a two-request move would
pass through. The consequence for a client is simple and strict: **send the complete intended
parent reference, or no ancestor key at all.** A form that PATCHes every field it rendered will
silently detach the row unless it includes the parent it is showing.

Aisles have a single ancestor (`zoneId`), so the same three cases apply without the interaction:
omitted = unchanged, `null` = detach to the building, a value = move into that zone.

### 6.3 Nothing is ever deleted

There is no `DELETE` on any of the 28 routes. Stock movements, GRNs and quality records name a
location forever, so `status: "disabled"` is how one leaves service — a delete would take the
evidence of everything that happened there with it. Label the button **Retire**, not Delete, and
expect retired rows to keep appearing in reads (filter with `?status=active` where a picker should
not offer them).

**Retirement does not cascade, deliberately.** Disabling a plant leaves its warehouses active;
disabling a zone leaves its aisles and bins exactly as they are, because stock is still physically
in them. A site can be declared closed before the last pallet leaves it. What retirement *does*
stop is anything **new** being attached underneath: creating a warehouse in a disabled plant, or
any storage row in a disabled warehouse or under a disabled parent, is a `409`. So a screen may
still show, and still edit, live children of a retired parent — and `activeWarehouseCount` on the
plant list is what tells an operator what is still standing inside a site they are about to close.

### 6.4 Codes are server-allocated, per org, and immutable

Each `(org, kind)` pair has its own counter: `PLT-001`, `WH-002`, `ZN-004`, `AI-010`, `RK-012`,
`SH-031`, `BIN-108`. The numeric part is zero-padded to at least three digits, so it grows to
`BIN-1042` past 999. Codes are allocated in the same transaction as the row, so the series has no
gaps for rows that were never created.

**Warehouse codes are unique per org, not per plant** — a code read off a label on its own is
never ambiguous, which is the point.

### 6.5 The facility address is the address feature's `Address`

`Plant` and `Warehouse` carry both `addressId` (the writable field) and `address` (its read-only
expansion, joined server-side so a table of twenty sites is not twenty more requests). `address`
is `null` when none is recorded — and that is a normal state, not an incomplete one: a site is
often created during onboarding before anyone knows its address.

It is the **same `Address` component** the address endpoints return, so one generated type serves
both. To attach one, create it through the address endpoints with `"type": "facility"` and send
the returned id as `addressId`. `"registered"` is also accepted where the factory *is* the GST
place of business; the type names the address's role, not who points at it.

### 6.6 `null` clears, omitted leaves alone

Every nullable field in every `PATCH` distinguishes the two. `{"managerMembershipId": null}` means
the manager has left; omitting the key means "I am not editing that". A client that fills its
PATCH body from a form state where empty inputs become `null` will wipe fields it never touched.

### 6.7 Numbers are numbers, with exact scales

Temperatures, humidity and load ratings are decimals with **exactly two decimal places** — a third
is rejected at the boundary rather than quietly rounded, because the database would round it
silently. Dimensions, `levelNumber` and `traversalSequence` are **integers**; dimensions are
millimetres. Responses give all of them as JSON numbers, never strings, so they compare
arithmetically.

### 6.8 Linking buildings while creating a site

`POST /facilities/plants` accepts `warehouseIds`, and it exists for one screen: the onboarding form
where a site and the buildings already captured for it are known at the same moment. It is a
convenience, not a second way to record the link — the link lives on the building, so the same
result comes from creating the plant and then sending `{"plantId": plant.id}` to each building.

Only a **live building of this org that stands on no site yet** may be named. A building already on
another plant is **refused, not moved**: moving one between sites is
`PATCH /facilities/warehouses/{id}`, and a create that silently took a building off a running plant
would be a surprise nobody asked for. Sending the same id twice is one attachment, and `[]` means
the same as leaving the field out, so a multi-select nobody touched is not an error.

The whole call fails as one — no plant is created when any id is refused, so the form can correct
the selection and send exactly the same body again. One status is returned for the whole request
(**404** when an id names no building of this org, **409** when one is disabled or already on a
plant), and `error.details.warehouses` lists **every** rejected id with its own reason, so all the
bad rows can be marked at once instead of being discovered one retry at a time:

```json
{
  "error": {
    "message": "That warehouse already belongs to a plant",
    "code": "WAREHOUSE_ALREADY_ON_PLANT",
    "details": {
      "warehouses": [
        { "id": "0f3c…", "reason": "not_found" },
        { "id": "97e2…", "reason": "already_on_plant" }
      ]
    }
  },
  "requestId": "…"
}
```

The **201 response is the plant alone** — it carries no buildings array. Read them back with
`GET /facilities/warehouses?plantId=<the new plant id>`, which is the same call the plant page
already makes.

---

## 7. Worked flow: recording a site from nothing

```ts
const base = `/api/v1/customer/orgs/${orgId}`;
const post = (path: string, body: unknown) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  }).then(handle);

// 1. Where the site physically is. 'facility' is the type — the default is 'shipping'.
const address = await post('/addresses', {
  type: 'facility',
  label: 'Plant 1 gate',
  line1: 'Plot 14, Phase II, Peenya Industrial Area',
  city: 'Bengaluru',
  state: 'Karnataka',
  stateCode: '29',
  postalCode: '560058',
  country: 'IN',
});

// 2. The site. Only `name` is required; the rest can be filled in later.
const plant = await post('/facilities/plants', {
  name: 'Peenya Plant',
  addressId: address.id,
  timezone: 'Asia/Kolkata',
  managerMembershipId: siteManager.membershipId, // from GET /members
});
// → 201 { plantCode: 'PLT-001', address: { … }, manager: { id, name }, status: 'active', … }

// 3. A building on it. Omit `plantId` for a 3PL or bonded store instead.
const warehouse = await post('/facilities/warehouses', {
  name: 'Main Stores',
  plantId: plant.id,
});
// → 201 { warehouseCode: 'WH-001', plantId: plant.id, … }

// 4. A zone. Environment lives here because that is how an electronics store is partitioned,
//    and put-away has to be able to ask a location whether it is ESD-protected.
const zone = await post('/storage/zones', {
  warehouseId: warehouse.id,
  name: 'Raw Store — ESD',
  isEsdProtected: true,
  minTemperatureC: 18,
  maxTemperatureC: 26,
  maxRelativeHumidityPercent: 60,
});

// 5. Aisle → rack → shelf → bin. Each names exactly one parent, or none.
const aisle = await post('/storage/aisles', {
  warehouseId: warehouse.id,
  zoneId: zone.id,
  name: 'Aisle A',
  traversalSequence: 10, // sparse, so an aisle can be inserted later without renumbering
});

const rack = await post('/storage/racks', {
  warehouseId: warehouse.id,
  aisleId: aisle.id,
  name: 'Bay A1',
  maxLoadKg: 500,
});

const shelf = await post('/storage/shelves', {
  warehouseId: warehouse.id,
  rackId: rack.id,
  name: 'A1-L3',
  levelNumber: 3,
  heightFromFloorMm: 1200,
  maxLoadKg: 120,
});

const bin = await post('/storage/bins', {
  warehouseId: warehouse.id,
  shelfId: shelf.id,
  name: 'A1-L3-04',
  lengthMm: 300,
  widthMm: 200,
  heightMm: 150,
});
// → 201 { binCode: 'BIN-001', … } — print this code on the bin.

// A skipped-level store is the same call with a different parent: a floor square in the
// bulk area is just a bin whose only ancestor is the zone.
await post('/storage/bins', {
  warehouseId: warehouse.id,
  zoneId: bulkZone.id,
  name: 'Bulk square 7',
  allowsMixedItems: true,
});
```

---

## 8. Building the tree view

There is **no endpoint that returns the whole tree**, and no stored full path on a row (docs/32
§4.3). Assemble it from the level lists, which is one request per level per building:

```
GET /storage/zones?warehouseId=…&status=active&limit=100
GET /storage/aisles?warehouseId=…&status=active&limit=100
GET /storage/racks?warehouseId=…&status=active&limit=100
GET /storage/shelves?warehouseId=…&status=active&limit=100
GET /storage/bins?warehouseId=…&status=active&limit=100
```

Then group client-side on the ancestor ids each row carries. Rows whose ancestor fields are all
null belong directly to the building — render them as children of the warehouse, not as orphans.

Three practical notes:

- **`limit` caps at 100.** A real store's bin count will exceed one page, so either page through
  bins per branch (`?shelfId=`, `?rackId=`) and lazily expand, or page the whole level and group as
  pages arrive. Do not assume one request is the whole floor.
- **Resolve `warehouseId` yourself.** Storage rows carry the id, not the building's name or code —
  keep the warehouse list you already fetched as the lookup.
- **Ordering is by creation time, not by code.** `?sort=asc` is the closest thing to code order,
  it matches code order in practice within one org's series, since both come from the same
  forward-only counter — but rows created in the same instant tie on `createdAt` and fall back to
  a random `id`, so do not rely on it. Across buildings the codes interleave anyway. For a display
  that must be sorted by code or by
  `traversalSequence`, sort within the page you hold.

---

## 9. Error reference

Envelope: `{ "error": { "message", "code" }, "requestId" }`. Log `requestId` — it is what a backend
log search is keyed on.

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Validation. The `message` is a `;`-joined list of `path: reason` pairs, e.g. `timezone: Not a recognised IANA time zone (e.g. Asia/Kolkata)`. Whole-body rules have no path and read as `body: …` — `body: At least one field must be provided` for an empty `PATCH`, `body: A storage location may name at most one parent` for two ancestors, `body: Min temperature (°C) must not exceed max temperature (°C)` for a backwards band. An unknown field is rejected here too, as is a malformed uuid in the path (`Invalid id`). There is no `details` object to read — show or parse the `message`. |
| 401 | `UNAUTHORIZED` | Missing, malformed or expired token. |
| 403 | `FORBIDDEN` | Not a member of `{orgId}`. (Also the status permission checks will use once attached.) |
| 404 | `PLANT_NOT_FOUND` · `WAREHOUSE_NOT_FOUND` | The row is not this org's, or does not exist. |
| 404 | `ADDRESS_NOT_FOUND` · `MEMBERSHIP_NOT_FOUND` | A referenced address or manager membership is not in this org. **404, not 403, on purpose** — the endpoint must not confirm that a row it will not show exists somewhere else. |
| 404 | `ZONE_NOT_FOUND` · `AISLE_NOT_FOUND` · `RACK_NOT_FOUND` · `SHELF_NOT_FOUND` · `BIN_NOT_FOUND` | The row, or a parent named in the body, is not this org's. |
| 409 | `PLANT_DISABLED` | Attaching a building to a retired site. |
| 409 | `WAREHOUSE_DISABLED` | Adding storage to a retired building. |
| 409 | `ZONE_DISABLED` · `AISLE_DISABLED` · `RACK_DISABLED` · `SHELF_DISABLED` | The named parent is retired. |
| 409 | `PARENT_IN_OTHER_WAREHOUSE` | The named parent stands in a different building. No foreign key can catch this, so it is the check that keeps "where is this" from having two answers. |
| 409 | `STORAGE_PARENT_CONFLICT` | Two parents, caught by the database rather than the schema — reachable on a `PATCH` whose single ancestor field collides with one already in the row. |
| 409 | `ZONE_TEMPERATURE_BAND_INVALID` | A `PATCH` sending one end of the band past the other end already stored. The database is the only place that sees both values, which is why this is a 409 while the same mistake in a create is a 400. |
| 409 | `PLANT_CODE_EXISTS` · `WAREHOUSE_CODE_EXISTS` · `ZONE_CODE_EXISTS` · `AISLE_CODE_EXISTS` · `RACK_CODE_EXISTS` · `SHELF_CODE_EXISTS` · `BIN_CODE_EXISTS` | Unreachable in normal operation, since codes are server-allocated and no endpoint accepts one. Kept as the honest answer if a counter is ever rewound by a restore. Retrying the create is the right response. |

---

## 10. Behaviours that look like bugs and are not

1. **A plant with no address and no manager is valid.** Onboarding creates sites before either is
   known. `address: null` is not an error state to badge.
2. **A warehouse with `plantId: null` is not orphaned** — it is offsite (3PL, bonded, rented).
   Give it its own row in the UI, not a "missing plant" warning.
3. **A bin can name no ancestor but its warehouse.** Levels are skippable; that is a marked floor
   square, not corrupt data.
4. **A retired plant can contain active warehouses**, and a retired zone can contain active bins.
   Retirement does not cascade (§6.3).
5. **`manager.name` can be `null` while `manager.id` is set** — the person never set a full name.
   Key off `id`.
6. **`activeWarehouseCount` counts only live buildings**, so it can be `0` for a site that visibly
   still lists retired ones. It exists to answer "is anything still operating here" before
   retirement.
7. **Create responses are fully resolved** (joined manager name, creator name, expanded address),
   because the server re-reads the row rather than echoing the insert. You do not need a follow-up
   `GET`.
8. **`search` matches code *or* name** as a case-insensitive substring; `%` and `_` are literal.

---

## 11. Not built yet

Anything below is absent by decision or by sequencing, not overlooked:

- **Permissions.** No `checkPermission` on any of the 28 routes (see the caveat at the top).
- **Audit rows.** Facility and storage mutations are logged, but they do not write `audit_log`
  rows; there is no audit surface for this feature to read.
- **No bulk create.** A rack of 6 shelves × 20 bins is 126 requests today. A generator endpoint is
  the obvious next thing to want.
- **No stock link.** Nothing in this feature reports what is *in* a bin. `docs/32` §4.4 records
  that stock naming a bin is assumed by the schema and still to be signed off, and §6 covers the
  migration of `inventory_items.location`.
- **No warehouse nesting.** A building is a flat child of a plant or of nothing. `docs/32` §3.5
  designs nesting; the code deliberately does not implement it, so there is no
  `parentWarehouseId`.
- **No zone `function` vocabulary** (`receiving` / `raw_store` / `wip` / `quarantine` …). Open in
  `docs/32` §4.5; today a zone's purpose lives in its name.
- **No handling units** (trays, reels, totes, pallets) — deferred, `docs/32` §5.
