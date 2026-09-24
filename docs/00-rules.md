# 00 — Rules

House rules that outlive the change that prompted them. A rule lands here the moment it is decided,
so the next person building something of the same shape inherits it instead of re-arguing it. Add
to this file as rules are set; do not restate what the code already says.

**§1–7 — the platform-owned global lists.** Conventions that apply to every list the **platform
owns and every organization reads**. Decided 24 Sep 2026, with `global_msl_levels` as the first
table built under them.

These lists are not tenant data. A unit, a packaging form and a moisture level mean the same thing
to every company on the platform, and a document that crosses two companies — a quote, an order, a
receipt — has to name the same row on both sides. That single fact is what every rule below follows
from.

**§8 — document numbering.** How anything an organization numbers under its own name is printed,
and which year its series carries.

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

---

## 8. Document numbering

Decided 24 Sep 2026, when `po` and `pi` were added to `org_code_sequences`.

> A number an organization issues under its own name is printed **`<PREFIX>-<SERIES>-<NNNNN>`**.
> The **series is the financial year** for a commercial document, the **calendar year** for an
> operational record, and **absent** for a code that names a thing rather than an event.

```
PO-2026-27-00023    purchase order       commercial   financial year   org_code_sequences 'po'
PI-2026-27-00007    proforma invoice     commercial   financial year   org_code_sequences 'pi'
NCR-2026-00021      non-conformance      operational  calendar year
CAPA-2026-00008     corrective action    operational  calendar year
DISC-2026-00012     inward discrepancy   operational  calendar year
PLT-001             plant                a thing      none             org_code_sequences 'plant'
BIN-000412          storage bin          a thing      none             org_code_sequences 'bin'
```

One separator — the hyphen — everywhere. The slash in `PO/2026-27/0023` is gone.

### Why the financial year for a commercial document

**Because of the question the number is asked.** Nobody asks for "2026's purchase orders". They ask
for FY 2026-27's, because that is the unit a return is filed in, a set of books is closed in, and
an audit is scoped to. A series that restarts on 1 April answers that in one query.

A calendar series cannot. It splits one financial year's documents across **two** series —
`PO-2026-…` for April to December, `PO-2027-…` for January to March — and neither is the complete
set anyone is actually asking for. The number would have stopped being an answer and become
something you filter around.

This is the whole reason, and it is worth being clear that it outweighs two real arguments the
other way:

- **It costs uniformity.** A PO and an NCR no longer share a shape. Accepted, because they do not
  share a meaning either: the shapes should differ exactly where the meaning does. Forcing one
  format onto both would make the PO series wrong in order to make a table of examples tidy.
- **It costs four characters, and the year cannot be written as one number.** `2026-27` needs both
  halves. A bare `2026` on a document dated February 2027 reads as a year stale to anyone who takes
  it for a calendar year, which is how a bare year is read. So the series carries both halves.

### Why the calendar year for an operational record

A non-conformance is not an accounting event. No book closes on it, no return reports it, and "this
year's NCRs" means the calendar year to everyone who asks. Giving it a financial year would make
the series answer a question nobody puts to it. `NCR`, `CAPA` and `DISC` stay as they are.

### Why no year at all for a thing

`PLT-001`, `BIN-000412`, `CNT-001`, `IPN-000039` name something that exists, not something that
happened. A bin is numbered once and keeps its number for as long as the shelf exists; restarting
that counter each year would put two different bins under one label. These store `NO_SERIES`
(`''`) and keep one counter for ever.

### Deciding which one a new counter takes

Ask what the number will be asked for later:

| If someone will ask… | Series | Example |
|---|---|---|
| "all of these for FY 2026-27" — a filing, a return, an audit, a set of books | financial year | PO, PI |
| "all of these this year" — a review, a trend, a period report | calendar year | NCR, CAPA, DISC |
| "where is this one" — a label on a shelf, a part, a carrier | none | PLT, BIN, CNT, IPN |

The year comes from **one shared helper** either way — `financialYear` or `documentYear` in
`shared/helpers/document-series.ts`. Never a local copy: two functions deriving the year
independently is how a PO and its own PI end up in different series on the same deal, which nobody
notices until the two documents are lined up.

**The financial-year boundary is LOCAL time**, 1 April where the business is. It was UTC in all
three copies this replaced, which put anything issued in India between 00:00 and 05:30 IST on
1 April into the previous financial year — 5.5 hours of wrong books a year, on the one document
class whose series exists to be right about that. Corrected in the same change.

### Where the number comes from

`org_code_sequences`, keyed `(org_id, kind, series)`, allocated by `allocateOrgCode` — **never a
second implementation**, because a second one is a second way to skip a number. Allocation runs in
the SAME transaction as the insert of the row it names, so a rollback releases the number and the
series gains no hole for a document that was never issued.

**Per org, not platform-wide.** A shared series would tell every customer how many POs the others
have raised, since the number is printed on the document. The platform-wide `number_sequences` is
for documents the PLATFORM issues as seller — a different thing that happens to look similar, and
the source of `ORD/2026-27/0035` and `SHP/2026-27/0035`, which keep the older printed shape until
they are reshaped in their own change.

### Five digits, and the prefix is stored

The pad is five, matching what the existing year-stamped series print — these are read on the same
screens, and `PO-2026-27-023` beside `NCR-2026-00021` looks like one of the two is wrong. That puts
a PO number at exactly **16 characters**, which is the ceiling CGST Rule 46(b) sets for an invoice
series: there is no room to lengthen the prefix or the pad without breaking it.

The prefix is seeded from `ORG_CODE_PREFIXES` on a counter's **first** allocation and left alone
afterwards, so an org that changes its scheme keeps the numbers already printed on documents people
hold.
