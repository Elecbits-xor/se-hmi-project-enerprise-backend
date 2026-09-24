# 00 — Rules: the platform-owned global lists

Conventions that apply to every list the **platform owns and every organization reads**. Decided
24 Sep 2026, with `global_msl_levels` as the first table built under them.

These lists are not tenant data. A unit, a packaging form and a moisture level mean the same thing
to every company on the platform, and a document that crosses two companies — a quote, an order, a
receipt — has to name the same row on both sides. That single fact is what every rule below follows
from.

---

## 1. Naming

> A list the platform owns and every organization reads — **no `org_id`, platform writes only,
> nothing deleted** — is named **`global_<plural noun>`**.

| Table | Holds |
|---|---|
| `global_msl_levels` | Moisture sensitivity levels and their floor life |
| `global_uoms` | Units of measure |
| `global_packagings` | The forms material arrives in |

The prefix earns its place by answering, in the table name itself, the question every reader asks
on meeting one of these: **is this scoped by org?** Nothing else in the schema answers that without
opening the file, and a query that forgets to scope tenant data is the worst bug this codebase can
have.

`catalogue_requests` keeps its plain name: it is not a list, it is the conversation about one, and
it *is* org-scoped.

### What must NOT be renamed with the table

| Surface | Example | Why it stays |
|---|---|---|
| API paths | `/api/v1/uoms`, `/platform/packagings` | A contract with the frontend. Renaming buys nothing and breaks screens |
| Response fields | `{ "uoms": [...] }` | Same |
| **Stored codes** | `uom-nos`, `pkg-reel`, `msl-3` | **Data.** Rows hold them, documents print them, caches key on them |

So a rename is internal: the table and the TypeScript identifier, nothing a client can see.

---

## 2. Who may write

**Only the platform.** An organization reads, and nothing else — no create, no edit, no disable.

An organization that needs an entry it cannot see **asks** for it through
`POST /api/v1/orgs/{orgId}/catalogue-requests`, and platform staff approve (the entry is created
and linked to the request) or reject it with a reason.

**The exception is a list that transcribes a standard.** `global_msl_levels` has no request flow:
J-STD-020 defines the levels, so an organization has nothing to ask for — if a level is missing,
the seed is wrong.

## 3. Nothing is ever deleted

`status: 'disabled'` is retirement. It stops NEW references; every existing one keeps resolving,
because a receipt printed last March names a unit and that document has to stay readable for ever.

A list may therefore never gain a `DELETE` endpoint. A wrong row is withdrawn, and a right one
added.

## 4. The code is derived from the name, and frozen

`uomCodeOf('Numbers')` → `uom-numbers`; `mslCodeOf('MSL 5A')` → `msl-5a`;
`packagingCodeOf('Cut Tape')` → `pkg-cut-tape`.

- **Never supplied by a caller.** There is no field for it on any create body.
- **Never changes**, not even when the row is renamed: other rows resolve through it, so a code
  that followed an edit would move under them.
- Addressed case-insensitively in a path (`/platform/uoms/UOM-NOS` finds `uom-nos`).

Because the code comes from the name, a duplicate name can surface as either a name conflict or a
code conflict, depending on which constraint the database hits first. Both mean the same thing and
belong on the name field.

## 5. The list lives in a seed script, never in a migration

`db:seed-units`, `db:seed-packagings`, `db:seed-msl-levels`.

A migration is frozen history: it cannot be corrected, cannot be re-run, and hands every fresh
database whatever the list happened to be the day it was written. A catalogue changes; its home has
to be a file that can be edited and re-run. (Migration `0109` exists only to empty a list an earlier
migration had seeded.)

Every such script follows the same two rules:

1. **A row that left the list is deleted — but only if the seed created it**
   (`created_by_membership_id IS NULL`). A row the platform added through the API is theirs, and is
   left in place and reported.
2. **The status of an existing row is never touched.** Disabling something is a decision staff
   made; a deploy step must not quietly switch it back on.

Once anything references a list, its seed must also **refuse to delete a referenced row** — see
`seed-units.ts`, which checks `catalogue_requests` before deleting and names what it kept.

## 6. Reading and writing from elsewhere

- Another table references a list by **`<thing>_id` FK**, never by copying its text. `components`
  is the worked example: `msl_level_id` is the answer, and `msl_raw` beside it is only the
  supplier's own wording, kept so a normaliser can be re-run without refetching.
- **A supplier's string is normalised at the boundary**, and an unrecognised one **logs and stores
  null — it never invents a row**. A level nobody can tell from a real one is how a reel eventually
  gets baked by a number somebody mistyped.
- **Null never overwrites.** A later enrichment that brings no value leaves what is already there:
  `coalesce(excluded.msl_raw, components.msl_raw)`.
- Anything about to store an entry calls the service's **`resolveUsable(code)`**, which 404s on an
  unknown code and 409s on a withdrawn one — so every flow refuses the same way instead of each
  inventing its own check.

## 7. Routes

| | |
|---|---|
| Organization read | **neutral**, no portal prefix: `GET /api/v1/uoms`, `/packagings`, `/msl-levels`. A unit is the same unit from either face |
| Platform writes | `/api/v1/platform/<list>`, gated by `loadPlatformMembership` |
| Permission keys | **none.** Reading needs a signed-in user; writing needs a platform membership, which IS the capability on that tree |

There is **no single-row endpoint** on any of these lists: they are small, every row carries every
field, and a client looks one up in the list it already holds.
