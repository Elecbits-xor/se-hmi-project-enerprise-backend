# 46 — The dispatch shipping label

## What the ticket asks

> The backend generates a shipping label for each dispatch.
> The backend stores the generated label.
> The label is printed and put on the item before dispatch.

Item 2 of the OMS dispatch-flow ticket.

**Scope settled 2026-11-02.** This branch carries **item 2 and item 3**. Item 3's shipment type
and transport mode are designed in decision 6; its third field, packaging type, is now in scope
and is the one thing still undefined — see below.

**Not ours:** item 1 (the document upload gate), the pick list, and QC before dispatch. Decision
9's role-to-kind map is the natural foundation for item 1, so whoever takes it should read this
note first.

---

## The headline: almost none of this is new machinery

Every piece a shipping label needs already exists in this repository, built for two other
documents. The work is assembling them for a third, not inventing a pipeline.

| Piece | Where it already lives | Built for |
|---|---|---|
| HTML → PDF | `shared/pdf/render.ts` → `renderHtmlToPdf(html)` | PO/PI, GRN |
| Barcodes | `shared/pdf/barcode.ts` → `barcodeSvg()`, **code128 / datamatrix / pdf417 / qrcode** | GRN labels |
| Embedded fonts | `shared/pdf/fonts.ts` → `pdfFontFaces()`, `PDF_SANS`, `PDF_MONO` | both |
| Staleness | `shared/pdf/document-hash.ts` → `hashDocumentModel({ model, templateVersion })` | PO/PI |
| Store + reuse a generated PDF | `po-pi.document.service.ts` → `ensureDocument` | PO/PI |
| Label model / renderer split, responsive to sticker size | `grn.labels.ts` + `grn.labels.html.ts` | GRN |
| Paper attached to a consignment | `shipment_documents` | dispatch |

**`grn.labels.ts` is the closest precedent and should be read before anything is written here.**
It is a sticker, not a sheet: `@page { size: <w>in <h>in; margin: 0 }`, a field model separate
from the page, a `GRN_LABEL_TEMPLATE_VERSION` that forces a re-render when the layout moves, and
`grnLabelLayoutFor(widthIn, heightIn)` which picks a field arrangement from the sticker's aspect
ratio. Its endpoint returns JSON carrying a `regenerated` flag, so labels are already stored and
served from storage rather than rebuilt per request.

---

## What a shipping label can say, and where each field comes from

Everything below is already on `shipments` or one of its snapshots. Nothing needs a new read.

| Field | Source | Notes |
|---|---|---|
| Ship to — name, address, state, pincode, phone | `shipments.ship_to_snapshot` | Frozen at dispatch; the whole point of a snapshot |
| Ship from — the seller's entity | `shipments.ship_from_snapshot` | |
| Shipment number | `shipments.shipment_number` | The obvious barcode payload |
| **Box `n` of `N`** | the render index, and `shipments.box_count` | The reason the label is per box at all |
| Total weight | `shipments.total_weight_kg` | The CONSIGNMENT's, printed on every box so one box tells you the whole |
| Carrier, AWB / LR | `shipments.carrier`, `tracking_number` | Often blank at label time — the carrier is booked later |
| Vehicle number | `shipments.vehicle_number` | |
| Challan number / date | `shipments.challan_number`, `challan_date` | |
| E-way bill number | `shipments.e_way_bill_number` | India, above the prescribed value |
| Order / project reference | `shipments.order_id`, `project_id` | For the receiver to match it against a PO |

**Live data, for sizing the work:** 71 shipments, 65 with a packing list, 13 shipment documents.
Per-box dimensions are NOT in the table above because the prerequisite below deletes them — see
there for why.

---

## Prerequisite — the packaging rework

**The label cannot be built before this lands**, because `Box n of N` needs an N it can trust.

### What is wrong today

`shipments.packages` is a nullable `jsonb` shaped
`{ count, totalWeightKg, boxes: [{ lengthCm, widthCm, heightCm, weightKg }] }`. It holds the same
fact twice — `count` and `boxes.length` — and nothing makes them agree. They happen to agree in
every live row only because almost nothing writes both.

| | Live rows |
|---|---|
| with a packing list | 65 of 71 |
| with `count` | 63 |
| with `boxes[]` | 8 |
| with both | 6 |
| **disagreeing** | **0 — today** |

The column's own comment says it is jsonb "because nothing queries inside it". The label queries
inside it, so that reason expires.

### The change

Replace the whole jsonb with two plain columns:

```
shipments.box_count        integer  NOT NULL DEFAULT 1  CHECK (box_count > 0)
shipments.total_weight_kg  numeric  NULL
```

**Per-box dimensions are deleted, not migrated.** Nothing collects them — the dispatch form has no
inputs for them — only 8 rows carry them, and nothing reads them. Keeping an array nobody fills is
how the inconsistency got here.

**Total weight stays.** 63 of 65 rows have it, the form already asks for it, and it has three real
uses: carriers charge by it, the label prints it, and an e-way bill or LR records it.

Two columns rather than a child table or a composite type, because once the dimensions are gone
the content is one number and one weight. There is no array left to contradict a count, so the
inconsistency becomes unrepresentable rather than merely checked — and the database can finally
enforce something, which the jsonb never could.

### Why no per-box weight, even an optional one

Considered and rejected: a nullable `weight_kg` per box now, "so the option is there later".

It rebuilds the bug this section removes. A per-box weight beside an authoritative
`total_weight_kg` can disagree with it — the same shape as `count` against `boxes.length` — and
the first time someone fills three boxes of five, the label has to choose which number to
believe. An optional column that is almost never filled is not a stepping stone; it is the
inconsistency, kept.

It is also structurally larger than it looks. Per-box data means boxes stop being a NUMBER and
become ROWS, which is a `shipment_packages` table — the design this section deliberately set
aside.

**The upgrade path stays clean without it.** When per-box data is genuinely wanted:

```
shipment_packages (shipment_id, position, weight_kg?, length_cm?, width_cm?, height_cm?)
```

and at that point `box_count` becomes `COUNT(*)` and `total_weight_kg` becomes `SUM(weight_kg)` —
both DERIVED, neither stored, so no contradiction is representable. That is a migration from
where this leaves things, not a rewrite of it.

The judgement that settles it: per-box data is a **maybe**, not a near-term requirement. Had it
been scheduled, the table would be worth building now to avoid two breaking changes to the same
API. It is not, so the cheaper shape wins until something asks for more.

### Migration, in the order 0197/0198 used

**Four columns, one migration.** Decision 6 adds `shipment_type` and `transport_mode`, and they
belong in the same change: the same table, the same three write sites, the same frontend form, and
the same breaking response shape. Shipping them separately means paying that cost twice.

| | |
|---|---|
| `A` | add `box_count`, `total_weight_kg`, `shipment_type`, `transport_mode` |
| `A2` | seed the `label` global kind, add `shipping_label` to the `shipment_document_kind` enum, re-file existing GRN labels, and backfill the shipment documents that HAVE a file and whose global kind is missing or `other` — decisions 7, 8 and 9. Separate from `A`: different tables, ships on its own |
| **backfill** | `count` → `box_count`, defaulting to **1** where null; `totalWeightKg` → `total_weight_kg`. `shipment_type` takes its `national` default — every one of the 71 live shipments is domestic, so that is a fact rather than a guess. `transport_mode` stays null. Dry run by default, `--apply` to write |
| `B` | drop `shipments.packages` |

Dropping in its own migration is what lets the backfill be re-run and inspected while the old
data is still there. The live rows are test data, so a box count of 1 where none was stated is
acceptable here — it would not be on real consignments.

### Knock-on

- `PACKAGES_REQUIRED` at the `ready` transition becomes "a box count", which `NOT NULL DEFAULT 1`
  already guarantees — so the rule may simply go
- `ShipmentDetail.packages` changes shape: a **breaking API change**
- `orders.shipment.repository.ts` carries most of it (18 references)
- **THREE write sites, not one.** `packages` is accepted by `createShipmentSchema`,
  `updateShipmentSchema` AND the `ready` transition, which reads
  `input.packages ?? shipment.packages` and refuses when neither says anything. Miss the third and
  consignments created before the change can never be marked ready
- `describesPackaging` loses its purpose. It exists to catch a packing list that validates but
  says nothing (`{}` and `{"boxes":[]}` are both truthy), and `box_count NOT NULL DEFAULT 1`
  leaves no such state. Delete it deliberately rather than leaving a guard that can no longer fire
- Frontend: five components. The dispatch form drops **Package Count** in favour of a box count,
  keeps total weight as a typed field, and gains the two new pickers

---

## Decisions to settle before building

These change the shape of the work, so they are questions rather than a design.

### 1. One label per shipment, or one per box? — **SETTLED: per box, count only**

**Reversed.** It was first settled as per shipment, on the grounds that 7 of 71 shipments had no
packing list at all. The packaging rework below removes that objection — `box_count` becomes a
`NOT NULL DEFAULT 1` column, so every shipment has a number — and the original reasoning no
longer holds.

**Per box is what the industry does**, and the argument that settled it is the one a per-shipment
label cannot answer: the same sticker on all five boxes makes no box individually identifiable,
so a box lost in transit is invisible until someone opens the rest and works out what is missing.
`Box 2 of 5` makes it visible at the gate.

**Count only — NOT contents.** A label naming what is inside its box needs an item-to-box
assignment, and nothing links `shipment_items` to a box today. That is a real feature with its own
UI and join table, and it is out of scope here. What `box_count` alone buys is the loop: render
`1..N`, print `Box n of N`, and each piece is identifiable.

The three levels, so the next person sees which one this is:

| Level | Needs | Gives |
|---|---|---|
| Per shipment | nothing | N identical stickers; a lost box is invisible |
| **Per box, count only — THIS ONE** | `box_count` | `Box n of N`; a missing box is visible on delivery |
| Per box, with contents | an item-to-box link, plus a UI to assign | each label lists what is in that box |

Level 3 is left open by this design rather than closed off: the renderer already takes a box
index, so contents become another field on a label that already exists.

**Every label still carries the consignment totals** — box count and total weight — so a reader
holding one box knows how many there should be.

### 2. Sticker size — **SETTLED: a parameter, default 4x6in**

Width and height as query parameters, as GRN already does, so a warehouse prints on the stock it
has rather than the stock we assumed. 4x6in is the shipping standard and the default.

**GRN's layout chooser does NOT transfer, and should not be reused.** `grnLabelLayoutFor` arranges
a uniform grid of field:value pairs and picks `pairsPerRow` from the aspect ratio — right for a
receiving sticker, where every field has equal standing. A shipping label is hierarchical: the
courier reads SHIP TO, the scanner reads the barcode, and everything else is secondary. What
varies with size here is not how many pairs fit a row but **which zones survive**.

**TWO layouts ship: portrait and landscape**, chosen by which side is longer. The parameter sets
the physical size; the layout decides the arrangement.

**4x6in is the MINIMUM.** Larger is fine — a bigger sticker gets the same arrangement with more
room — but anything smaller is refused with a clear error rather than rendered. Two reasons: a
code128 needs a minimum module width or the sticker silently stops scanning, and the tiers below
only fit from 4x6 up.

Compact arrangements for smaller stock (4x3, 3x2) were drawn and **deliberately dropped from this
change**. They are a different layout, not a smaller version of this one: everything below tier 2
has to go, which is a set of judgements about what a warehouse can do without. Worth making when
something actually asks for it, rather than guessing now and shipping an untested second layout.

### What the label prints

Drawn to rough scale. The same fields in every size — what changes is how many tiers fit.

#### 4 x 6 in — portrait, the default

```
+--------------------------------------------------+
|  BOX 2 OF 5             SHP-2026-27-00041        |
+--------------------------------------------------+
|  SHIP TO                                         |
|                                                  |
|  Elecbits GHP                                    |
|  Gate 3, MG Road, Cater                          |
|  4th Floor                                       |
|  Bengaluru, Karnataka 560064                     |
|  IN                                              |
|  Harsh - 9876543210                              |
+--------------------------------------------------+
|  FROM                                            |
|  Azoox - Bengaluru, Karnataka 560064             |
|  9876543210                                      |
+--------------------------------------------------+
|                                                  |
|   |||| || |||| | ||| || |||| || ||| ||||  ||||   |
|   |||| || |||| | ||| || |||| || ||| ||||  ||||   |
|              SHP-2026-27-00041                   |
|                                                  |
+--------------------------------------------------+
|  AWB   || ||| || |||| || ||  |||                 |
|        BD-77314455219                            |
+--------------------------------------------------+
|  Weight   12.4 kg (consignment)                  |
|  Boxes    5                                      |
|  Order    ORD-2026-27-0088                       |
|  Challan  DC-1182 - 02-11-2026                   |
|  E-way    3912 4455 6677                         |
|  Carrier  Blue Dart                              |
+--------------------------------------------------+
```

#### 6 x 4 in — landscape, two columns

Same fields, same labels, same values as above. Only the arrangement differs.

```
+---------------------------------------+---------------------------------+
|  BOX 2 OF 5                           |        SHP-2026-27-00041        |
+---------------------------------------+---------------------------------+
|  SHIP TO                              |  |||| || |||| | ||| || ||||     |
|                                       |  |||| || |||| | ||| || ||||     |
|  Elecbits GHP                         |       SHP-2026-27-00041         |
|  Gate 3, MG Road, Cater               |                                 |
|  4th Floor                            |  AWB  || ||| || |||| ||         |
|  Bengaluru, Karnataka 560064          |       BD-77314455219            |
|  IN                                   |                                 |
|  Harsh - 9876543210                   |                                 |
+---------------------------------------+---------------------------------+
|  FROM                                 |  Weight   12.4 kg (consignment) |
|  Azoox - Bengaluru, Karnataka 560064  |  Boxes    5                     |
|  9876543210                           |  Order    ORD-2026-27-0088      |
|                                       |  Challan  DC-1182 - 02-11-2026  |
|                                       |  E-way    3912 4455 6677        |
|                                       |  Carrier  Blue Dart             |
+---------------------------------------+---------------------------------+
```

### The format may change the ARRANGEMENT, never the DATA

A label is a legal and operational record. Two labels for the same consignment that differ in
what they SAY — because someone chose a different sticker size — are two different claims about
the same goods, and a receiver comparing a box against a packing note has no way to know which is
authoritative.

So, stated as a rule the renderer has to obey:

| May differ by format | Must NOT differ by format |
|---|---|
| Which column or zone a field sits in | The field's LABEL — `Carrier` is always `Carrier`, never folded into a neighbour |
| Where lines wrap | The field's VALUE, character for character, including its qualifier — `12.4 kg (consignment)`, never bare `12.4 kg` |
| Font size, spacing, rule weight | Which fields appear at all, at any size this change ships |
| The order zones are stacked in | The separators inside a value — `DC-1182 - 02-11-2026` keeps its dash |

The first draft of the landscape layout broke all three of the "must not" rows: it dropped
`(consignment)` from the weight, dropped the dash from the challan date, and folded `Carrier`
into the e-way line so the label no longer said which was which. Each looked like a space saving
and each was a change to the record.

**How to hold the line in code:** build the field list ONCE, as label/value pairs, and let the
layout decide only where to place them. A renderer that formats values per layout will drift
again — the first draft here did, inside a single document, written in one sitting.

### Tiers — what drops, and in what order

Fields are tiered and drop from the BOTTOM as the sticker shrinks, rather than everything
shrinking together until none of it is readable.

| Tier | Content | 4x6 portrait | 6x4 landscape |
|---|---|:-:|:-:|
| 1 | Box n of N, shipment number, barcode, ship-to name / city / PIN | yes | yes |
| 2 | Full ship-to address and phone | yes | yes |
| 3 | FROM block | yes | yes |
| 4 | Weight, box count, order reference | yes | yes |
| 5 | Challan, e-way bill, carrier, AWB barcode | yes | yes |

Both shipping sizes carry every tier — which is the point of setting the minimum at 4x6 rather
than designing a cut-down layout nobody asked for. The tiers are still written down because they
are the **drop order**: if a smaller sticker is ever added, this says what goes first, and a
larger one has the same answer in reverse for what to grow.

### 3. What does the barcode encode? — **SETTLED: code128 of the shipment number**

Always the shipment number, in code128, via the existing `barcodeSvg`.

**The AWB gets a second symbol only when one exists.** The tracking number is the carrier's and is
usually not known when the label is printed — most labels go on the box before the booking. A
placeholder is the one thing that must never be printed: a scanner cannot tell a placeholder from
a real value, so it would be read, logged and acted on.

That is also why the AWB sits in its own zone rather than beside the shipment number. An absent
zone collapses; an absent value inside a shared zone leaves a gap that reads as a printing fault.

### 4. Where is it stored? — **SETTLED: `ensureFiledPdf`, no migration**

Both options I first proposed were wrong, because there is already a third. `ensureFiledPdf`
(`documents/documents.generated.ts`) is the shared mechanism behind the PO, the PI, NCR and CAPA
reports **and the GRN labels**: give it a stable `key`, a `model`, a `templateVersion` and a
`renderHtml`, and it hashes, stores, files a `documents` row, reuses an unchanged render and
regenerates a file that has gone missing from the bucket.

So the label needs **no migration and no new column**:

| | |
|---|---|
| Key | `shipment-labels/<orgId>/<shipmentId>.pdf` — fixed per record, so a re-render replaces rather than accumulates |
| Kind code | `label` — a new seeded kind. See decision 7 |
| `frozen` | **Not a constant, and differs between generating and serving.** See 5a |
| `share` | `null` for now; a label is the seller's operational paper, not something the buyer's file room needs |

**Superseded by decision 8.** This section first concluded that `shipment_documents` stays
untouched, reasoning that the table is for legal paper. It is not — its purpose is "which paper
belongs to which consignment", and the shipment screen lists from it. The label IS filed there.
`ensureFiledPdf` still owns the FILE; decision 8 is about the ROW that points at it.

### 5. When is the label generated, and does dispatch require it? — **SETTLED**

**Generated on the `ready` transition, so it exists between `ready` and dispatch.**

`ready` is the right moment for two reasons. It already refuses without a packing list, so
`box_count` is guaranteed — `Box n of N` has an N to print. And `ready` means the boxes are packed
and the paperwork is done, which is when a warehouse prints labels.

**Dispatch is NOT separately gated on the label.** Generating it at `ready` means it is never
absent, so a gate would buy nothing. If a missing label should ever block dispatch, it belongs in
ticket item 1's document rule — one place, one error, one list of what is missing. Two gates built
separately means two error codes and two places to look when dispatch will not go.

A **gate** blocks a transition; a **trigger** decides when something is produced. This is a
trigger. The only gate in this area stays the one item 1 introduces.

### 5a. Rendered TWICE, and `frozen` belongs to the read — **SETTLED**

`ensureFiledPdf` takes a `frozen` flag: false re-renders whenever the model changes, true serves
the stored bytes whatever they were rendered from. The same function both generates and serves,
and **the two need different answers**.

**Why a single value does not work.** The dispatch transition writes the courier details itself —
`carrier`, `trackingNumber`, `trackingUrl`, `eWayBill`, `challanNumber`, `challanDate`,
`vehicleNumber` are all set by `action === 'dispatch'`, in the same transition that stamps
`dispatchedAt`. A rule of `frozen: dispatchedAt !== null` would therefore freeze the label at the
precise moment those fields arrive, and freeze it WITHOUT them — leaving every dispatched label
permanently missing the AWB, the challan number and the e-way bill, which are among the few
things a courier label exists to carry.

So the label is rendered twice, and only the read path freezes:

| Called from | `frozen` | Why |
|---|---|---|
| the `ready` trigger | `false` | First render. No courier details yet — the carrier is usually booked later |
| the `dispatch` trigger | `false` | Re-render AFTER the transition has written carrier, AWB, challan, e-way bill and vehicle |
| the download endpoint | `dispatchedAt !== null` | Once the goods are gone, serve the bytes that went on the carton |

Before dispatch a corrected address or pincode reaches a reprint, because the label is an
instruction to a courier and a stale one sends the box to the wrong place. After dispatch the
sticker is physically on the carton and cannot change, so a reprint must match what went out
rather than what we would print today.

**Nothing can edit a shipment after dispatch anyway** —
`SHIPMENT_EDITABLE_STATUSES = ['draft', 'ready_to_dispatch']`, and the API refuses later with
`SHIPMENT_NOT_EDITABLE`: *"the goods have left and the record is history"*. So there is no later
correction for the freeze to miss. The freeze is belt to that braces.

This is the first place `frozen` is anything but a constant — the PO and PI pass a fixed value.
Worth saying out loud, because it reads like a mistake to anyone who has seen the other callers.

### 6. Shipment type and transport mode — **SETTLED: two new columns**

Ticket item 3 asks for `Shipment type: National / International` and `Transport mode`. Both are
designed here rather than in their own note, because the label is what consumes them.

#### Shipment type is STORED, not derived

`country` already exists on both address snapshots as ISO 3166-1 alpha-2, so
`shipTo.country !== shipFrom.country` looks like a free derivation. **It is not taken**, for two
reasons.

**The data will not support it.** All 71 live shipments are domestic, and already:

```
to=IN  from=IN    54
to=IN  from=null  12   <- nothing to compare
to=IN  from=In     2   <- casing
to=IN  from=in     1
to=In  from=In     1
to=IN  from=UN     1   <- not a country code
```

Four spellings of one country and a value that is not a country at all, before a single export
has been shipped.

**And it is not merely a fact about addresses.** International is a DECLARATION with
consequences: it changes which documents are required — a commercial invoice and a shipping bill
rather than an e-way bill, which is meaningless on an export. A declaration that a customs
officer may act on should not be inferred from the casing of a free-text field.

So the address comparison becomes a **default the user confirms**, exactly as `shipTo` and
`shipFrom` already are — both required with no server-side fallback, specifically so a person has
looked at them.

This is NOT the `count` vs `boxes.length` redundancy that section removed. That was one fact
written twice with nothing to reconcile them. This is a derived suggestion and a human
declaration, which are different facts that are *allowed* to differ — an exporter shipping from a
domestic address to a domestic freight forwarder is still exporting.

#### Transport mode — aligned to the e-way bill

An enum, with the values the e-way bill portal already uses, because that is the one place this
is legally consumed:

| Value | E-way bill code |
|---|---|
| `road` | 1 |
| `rail` | 2 |
| `air` | 3 |
| `sea` | 4 |
| `courier` | — (travels as road) |

**Source of truth for the codes:**
<https://docs.ewaybillgst.gov.in/apidocs/master-codes-list.html>

That is the government's own master codes list for the e-way bill API, and it covers more than
transport mode — unit, state, document and other code sets live there too. Check it before
inventing any enum that will eventually be sent to, or reconciled against, the portal: a value
that merely looks sensible to us has to be translated at the boundary, and a translation is a
place for the two to disagree.

**Applies to both shipment types.** The difference between national and international is which
documents each needs, not which modes are available — an export goes by air or sea more often,
but a road shipment to a neighbouring country is still a road shipment.

#### Columns

```
shipments.shipment_type   text/enum  NOT NULL DEFAULT 'national'   -- national | international
shipments.transport_mode  text/enum  NULL                          -- road | rail | air | sea | courier
```

`shipment_type` is `NOT NULL` with a default because every existing shipment genuinely is
domestic — the backfill is honest rather than a guess. `transport_mode` is nullable: it is often
unknown until the carrier is booked, which is the same reason the carrier fields are nullable.

#### What this unblocks on the label

An international label conventionally carries the destination country prominently and a
commercial invoice reference; a domestic one carries the e-way bill, which an export does not
have. That is a real branch in the facts tier — and it is the reason this decision was deferred
rather than guessed.

**SETTLED: the same arrangement, different facts.** One template, one branch in the fields tier.
`shipment_type` decides which facts are drawn, not which layout is used:

| Slot | Domestic | International |
|---|---|---|
| the regulatory line | e-way bill number | commercial invoice reference |
| destination country | part of the address block | **promoted to its own line** |
| everything else | identical | identical |

This holds the rule from "The format may change the ARRANGEMENT, never the DATA" from the other
side: here the arrangement is fixed and the facts vary. A field with no counterpart on the other
branch (an e-way bill on an export) is simply absent, exactly as a missing carrier is today.

**The risk, recorded:** an export label built by substitution reads as a domestic one with
swapped fields rather than what a customs desk expects. Accepted for now because no export has
shipped yet; the first one is the moment to check it against a real forwarder's requirement, and
`SHIPPING_LABEL_TEMPLATE_VERSION` exists so changing it later is a bump rather than a migration.

---

## Decision 7 — a `label` document kind — **SETTLED**

The label is filed in `documents` like every other generated PDF (decision 4). The question is
what KIND it is filed under, because that is what a reader filters on.

### None of the 15 seeded kinds fits

| Candidate | Its description | Why not |
|---|---|---|
| `commercial` | *"Purchase orders, invoices, delivery challans and quotations"* | The nearest family, but that list is specific — a sticker is not a commercial instrument. Filing it here dilutes a kind that currently means money paperwork |
| `other` | *"Anything that fits none of the above"* | Honest, and what GRN labels already use — but it is exactly what makes a label unfilterable |

The GRN label code already apologises for this: *"No seeded kind is a carton sticker, so the
receiving labels are filed as Other rather than under a kind that would mislabel them."*

### The change

**Seed one new kind** and point both label generators at it:

```
('label', 'Label', 'Carton, shipping and identification labels.')
```

```ts
// src/features/document-kind/document-kind.code.ts
grnLabels:     'label',   // was 'other'
shippingLabel: 'label',   // new
```

**One kind for both**, not `shipping_label` and `carton_label`. They are the same genus — a
sticker that identifies physical goods — and one kind means one filter returns every label in the
system, which is the point. If the two ever need separating, that is a filter on the owning
record, not a second kind.

### Where kinds are seeded, and how to add one

**`migrations/0174_backfill-document-kind-snapshots.sql`** holds the starting fifteen, as a plain
`INSERT ... ON CONFLICT ("code") DO NOTHING`. Its own header says why it is a migration rather
than a seed script: the next migration drops `documents.kind`, and the backfill in it is that
column's only reader, so the two have to run in the same `db:migrate`.

A new kind therefore goes in **its own migration**, following that file's shape — idempotent on
`code`, because kinds are also platform-managed: an admin creating "Label" through the UI derives
the identical code via `documentKindCodeOf`, so the row may already exist.

Nothing breaks if the row is missing. `GENERATED_DOCUMENT_KIND_CODES` holds a CODE, looked up on
each generate, and the lookup is documented as: *"A code the platform has not seeded files the PDF
with no kind rather than refusing to generate it."* The feature degrades to an unfiled PDF rather
than a failed dispatch.

### Backfill the existing GRN labels

`kind_snapshot` is a SNAPSHOT — a file keeps the kind it was filed under — so changing the code
only affects future renders. Existing GRN label rows stay `other` and the new filter would miss
them.

**Backfill them in the same migration.** Labels are regenerable artefacts, not evidence of
anything, so re-filing them rewrites no history. That is the opposite of the reason the snapshot
exists, which is to stop a renamed kind rewriting what a signed PO was filed as.

## Decision 8 — the label IS filed in `shipment_documents` — **SETTLED, revising decision 4**

Decision 4 said `shipment_documents` stays untouched, on the grounds that it is for legal paper
the consignment travels under. **That was wrong**, and the table's own doc-comment says so:

> `shipment_documents` — which paper belongs to which consignment (docs/40).

Which paper belongs to which consignment. Not which legal instrument. And `source` already has
`'generated'` as one of its two values, so a document the platform produces is explicitly
contemplated rather than grudgingly allowed.

The practical argument is the one that settles it: **the shipment screen already lists from this
table.** Filing the label there means it appears with no new fetch path, no key-prefix `LIKE`
query, and no second idea of what a consignment's paperwork is.

### Two taxonomies, and the label needs a value in BOTH

This is the part worth reading twice, because the two look like the same thing and are not:

| | `global_document_kinds` | `shipment_document_kind` |
|---|---|---|
| What it is | a TABLE, platform-managed, 15 rows | a pg ENUM, 3 values |
| Answers | what KIND of file is this? | what ROLE does this paper play for a consignment? |
| Values | `bom`, `gerber`, `commercial`, `other`, … | `delivery_challan`, `e_way_bill`, `tax_invoice` |
| Stored on | `documents.kind_snapshot` (frozen jsonb) | `shipment_documents.kind` |

`delivery_challan`, `e_way_bill` and `tax_invoice` are **not** global kinds — confirmed against
the database. A challan is filed in `documents` under the global kind `commercial` AND recorded in
`shipment_documents` with the role `delivery_challan`. One file, two classifications, answering
two different questions.

So the label takes:

| | Taxonomy | Value |
|---|---|---|
| Decision 7 | `global_document_kinds` — a new row | `label` |
| **Decision 8** | `shipment_document_kind` — a new enum value | `shipping_label` |

### The row

| Column | Value |
|---|---|
| `kind` | `shipping_label` (new enum value) |
| `source` | `generated` — the existing value for what we produce |
| `document_id` | the `documents` row `ensureFiledPdf` filed |
| `doc_number` | **null.** It is described as "the one home for all three numbers" — the portal's e-way bill number, the accounting system's invoice number, our own challan number. A label has no number of its own; its identity is the shipment number already printed on it |
| `doc_date` | null, for the same reason |

### One row per consignment, and what that means for sizes

`uq_shipment_documents_shipment_kind` is UNIQUE on `(shipment_id, kind)` — one row per role, by
design. The size parameter can produce several files, so the two ideas are kept apart:

- **The filed label** — one row, pointing at the default **4x6** render produced by the `ready`
  and `dispatch` triggers. That is THE label for the consignment.
- **Reprints on other stock** — still rendered, still stored and reused in `documents` under their
  own key, but **not filed**. Printing the same label on different paper is an operational act,
  not a second document.

That keeps the table's invariant intact and keeps the screen honest: one label per consignment,
which is what a person expects to see listed.

### Migration

Joins the `A2` group: a new enum value on `shipment_document_kind` alongside the new
`global_document_kinds` row. Both are additive and neither touches existing rows.

## Decision 9 — the two kinds must agree, and today they do not — **SETTLED**

Decisions 7 and 8 both stand: the label gets a `label` row in `global_document_kinds` AND a
`shipping_label` value in the `shipment_document_kind` enum. They answer different questions and
neither can be dropped — the global taxonomy is coarse by design (`delivery_challan`,
`e_way_bill` and `tax_invoice` all collapse to `commercial`), and the uniqueness rule
`uq_shipment_documents_shipment_kind` needs the role to be a real column on that table.

### But the pairing is not enforced, and the data shows it

Every shipment document, by role and by the global kind of the file behind it:

```
role              source      global kind    n
delivery_challan  generated   commercial      2   <- correct
delivery_challan  generated   (no kind)       4   <- missing entirely
delivery_challan  generated   other           1
delivery_challan  uploaded    other           1
e_way_bill        uploaded    other           3
tax_invoice       uploaded    other           3
```

**2 of 14 are right.** Two separate faults:

**Generated documents mostly work.** `GENERATED_DOCUMENT_KIND_CODES.deliveryChallan` is
`'commercial'`, so the path is correct; the 4 with no kind pre-date the kind system and the stray
`other` is from a window when the code was not yet seeded.

**Uploaded documents never work.** The attach path takes an ALREADY-UPLOADED `documentId` and
only records the role:

```ts
kind: input.kind,              // the ROLE
source: 'uploaded',
documentId: input.documentId,  // whatever kind the upload happened to give it
```

Nothing says a tax invoice is `commercial`. The uploader picks a kind in a general file dialog,
and the default is `other`.

### The fix

**A role to global-kind map, applied at attach**, mirroring what
`GENERATED_DOCUMENT_KIND_CODES` already does for generated files:

| Role | Global kind |
|---|---|
| `delivery_challan` | `commercial` |
| `e_way_bill` | `commercial` |
| `tax_invoice` | `commercial` |
| `shipping_label` | `label` |

**Fill a gap, do not overwrite a decision.** At attach, set the document's kind from the role only
when it is absent or `other`. A kind the uploader chose deliberately is left alone — `kind_snapshot`
is a snapshot precisely so a file keeps what it was filed under, and silently re-filing a
deliberate choice is the behaviour that snapshot exists to prevent.

**Backfill the existing rows** in the same migration, under the same rule — but only the rows a
backfill can actually reach.

Measured on the shared RDS, 2026-11-02:

| Global kind | Rows | Have a file | Backfillable |
|---|---|---|---|
| `commercial` | 2 | 2 | already correct |
| `other` | 7 | 7 | **yes** |
| none at all | 4 | **0** | **no** |

**The 4 rows with no kind have no `document_id` either.** They are challans that were numbered
and never rendered, so there is no file to re-file — `kind_snapshot` lives on `documents`, and
they have no `documents` row. Nothing is broken by that: they will take the right kind on the day
they are finally rendered, because `shipmentDocumentKindFix` runs at attach. The migration carries
a comment saying so, rather than silently appearing to fix 11 rows and fixing 7.

So: **7 rows backfilled, 2 already right, 4 unreachable until rendered.**

A note on the numbers themselves. An earlier read the same morning counted 14 rows with 3
`e_way_bill`s; this one counts 13 with 2. A teammate deleted one on the shared RDS between the two
reads. The migration is written as a rule over whatever is there, not against these counts, so the
drift changes nothing — but do not expect the figures above to still match when you run it.

**`kind_snapshot` is `jsonb`, not text** — it holds `{id, code, name}`. Match on
`kind_snapshot->>'code'` and write with `jsonb_build_object`; comparing the column to a bare
string silently matches nothing.

### Why this is in scope

It is not strictly the label's problem. It is here because the label is the first document to need
a global kind that is NOT `commercial`, which is what made the inconsistency visible — and because
shipping a fourth role into a mapping that is already wrong for the other three would bake it in.

## Decision 10 — retire `delivery_challans` — **SETTLED**

The challan is the one dispatch document we ISSUE rather than receive, and it has its own table.
Looking at it beside `shipment_documents` while settling decision 9, the overlap is real: **the
challan number is stored in three places**, and the rendered file is pointed at from two.

Settled: **`delivery_challans` goes.** Its facts move onto `shipments` and `shipment_documents`,
which already carry most of them.

### What is genuinely duplicated

| Fact | Lives in | Verdict |
|---|---|---|
| the number | `delivery_challans.challan_number`, `shipments.challan_number`, `shipment_documents.doc_number` | **three copies** |
| the date | the same three | three copies |
| the rendered file | `delivery_challans.document_key` + `documents` via `shipment_documents.document_id` | **two pointers to one file** |

`shipments.challan_number` is written only on dispatch, from free-text input
(`orders.service.ts:472`). On the live data 7 of its 8 values are exact copies of a row that
already exists — and one consignment has `EL-DC-26-0006` issued with `shipments.challan_number`
still null, so the two already disagree. `shipment_documents.doc_number` is **null on all 7**
generated challan rows; the number is read through the join today. Both are free to take it.

### Where each field lands

| From `delivery_challans` | To | Note |
|---|---|---|
| `challan_number`, `challan_date` | `shipment_documents.doc_number` / `doc_date` | already there, currently unused for this kind |
| `purpose` | **`shipments.challan_purpose`** | the enum moves as-is, 11 values |
| `notes` | **`shipments.challan_notes`** | used on 3 of 12 rows |
| `cancelled_at`, `cancel_reason` | **`shipment_documents`** | see below |
| `issued_at`, `issued_by_membership_id` | `created_at` / `created_by_membership_id` | already equivalent |
| `document_key`, `document_generated_at` | - | **dropped.** `documents` is where every other generated PDF lives |
| `challan_number_key` | - | dropped, see the series decision |
| `org_id`, `shipment_id`, `id` | - | the `shipment_documents` row carries all three |

`shipment_documents.delivery_challan_id` goes with the table, and with it the
`shipment_documents_source_shape` CHECK that depends on it.

### The four questions this raised, settled

**1. The void trail is KEPT.** Five of the twelve challans are cancelled, three of those had a
rendered PDF that went out, and **two consignments have three challans each** (one live, two
voided) — cancel-and-reissue is exercised, not theoretical. Today cancelling DELETES the
`shipment_documents` row and leaves the voided challan behind, so the trail lives only in the
table being dropped.

```
shipment_documents
  + cancelled_at    timestamptz
  + cancel_reason   text
  - unique(shipment_id, kind)
  + unique(shipment_id, kind) WHERE cancelled_at IS NULL
  + check (cancelled_at IS NULL) = (cancel_reason IS NULL)
```

The partial unique is the same shape `uq_delivery_challans_live_shipment` has today, and for the
same reason: cancel-and-reissue is the only honest correction for a numbered document, so voided
rows must be allowed to pile up beside the live one. **`cancelChallan` stops deleting the row**
and stamps it instead.

Note this also changes the label's upsert from decision 8 — `(shipment_id, kind)` is no longer
unconditionally unique, so the upsert targets the partial index.

**2. `purpose` and `notes` go on `shipments`**, not on the document row. One consignment, one
challan intent, read beside `ship_to` / `ship_from`.

> **Known consequence, accepted.** With the void trail kept on `shipment_documents` but the
> purpose on `shipments`, a voided challan's ROW survives while its purpose and notes do not -
> the consignment carries only the latest. Reissuing `job_work` as `supply` leaves no record that
> the voided one said `job_work`. The rendered PDF of the voided challan still says it, which is
> the record that matters; the database's account of it is lossy here by choice.

**3. The series is NOT enforced in the schema.** `uq_delivery_challans_org_number` is not
recreated. `allocateDeliveryChallanNumber` and `org_code_sequences` are the only guarantee -
currently `EL-DC-26-` at next value 12, `TE-DC-26-` at 2. A manual insert or a bug can produce
two `EL-DC-26-0010`s and nothing will notice. Deliberate: `doc_number` also holds suppliers'
numbers, which are theirs and may legitimately repeat (`DC-E2E-001` already sits on two
shipments).

**4. Deleting a consignment is blocked when it has a GENERATED document**, but still cascades for
uploaded ones — an attached file is just an attachment; a numbered document is not.

`shipment_documents.shipment_id` is CASCADE today, so without this a deleted consignment silently
takes its numbered challan with it and leaves an unexplained gap in the series. **An FK cannot be
conditional.**

**SETTLED: a `BEFORE DELETE` trigger on `shipments`**, hand-written in migration A3.

```sql
-- Refuse to delete a consignment that carries a document WE issued. A service-level check
-- cannot do this: a cascade reaching `shipments` from `orders` deletes the row without the
-- service ever running.
CREATE FUNCTION shipments_block_delete_with_generated_docs() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM shipment_documents
    WHERE shipment_id = OLD.id AND source = 'generated'
  ) THEN
    RAISE EXCEPTION 'shipment % carries an issued document and cannot be deleted', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
```

Chosen over a service check precisely for the cascade case. Uploaded rows still cascade: an
attached file is just an attachment.

#### DO LATER — translate the refusal, when there is something to translate it for

**The trigger cannot fire through the API today.** There is no shipment-delete endpoint, and
`shipments.order_id` and `shipments.project_id` are both RESTRICT, so nothing cascades into
`shipments` either. It currently guards only manual SQL and cleanup scripts — which is worth
having, so the trigger stays.

A `RESTRICT_VIOLATION = '23001'` constant was added to `src/db/errors.ts` and then **removed
again**: naming a code nothing catches is dead code, and the rule here is to add it with the
delete path rather than ahead of it.

**When a shipment-delete endpoint is built, it owes this:**

| | |
|---|---|
| catch | Postgres SQLSTATE `23001` (`restrict_violation`) |
| answer with | a 409 reading like the existing `CHALLAN_NOT_REMOVABLE` — "EL-DC-26-0010 was issued against this consignment; cancel it before deleting" |

**And one trap to avoid.** `23001` is raised by any genuine RESTRICT foreign key, not only by this
trigger. Catching it blindly and always saying "cancel the challan first" would mislead on an
unrelated RESTRICT. Either match the trigger's own message, or re-check for a generated document
before choosing the wording.

### The CHECKs have to be rewritten anyway

Two constraints on `shipment_documents` are affected by BOTH this and the label:

```sql
shipment_documents_source_shape    -- generated => delivery_challan_id IS NOT NULL
shipment_documents_generated_kind  -- source = 'uploaded' OR kind = 'delivery_challan'
```

The first references a column that is being dropped. The second allows exactly one generated
kind, so a generated `shipping_label` fails it. After this decision the pair becomes one rule:
**a generated row is one of the kinds we issue** — today `delivery_challan` and `shipping_label`
- and an uploaded row has a file. This is the constraint work migration A2 was already going to
have to do; it is now doing it for two reasons rather than one.

### What moves in code

| Today | After |
|---|---|
| `repo.findLiveChallan(shipmentId)` | the live `shipment_documents` row of kind `delivery_challan` |
| `repo.issueChallan(...)` | insert that row, number from `allocateDeliveryChallanNumber` (unchanged) |
| `repo.cancelChallan(...)` | stamp `cancelled_at` / `cancel_reason` instead of deleting |
| `repo.attachChallanDocument(...)` | set `document_id` on the row |
| `isChallanIssued` — the freeze rule pinning `ship_to` / `ship_from` / lines | unchanged in meaning, reads the new row |
| the 409 "Cancel the challan instead of removing it" | unchanged |
| `LIVE_CHALLAN_CONSTRAINT = 'uq_delivery_challans_live_shipment'` | the new partial index's name |

`orders.challan.ts` / `.html.ts` take their model from a different row shape but print the same
fields. The purpose and notes now come off the consignment rather than the challan, which is
where `buildDeliveryChallan` already reads everything else from.

`orders.documents.repository.ts` carries 28 of the ~60 references and is the bulk of the work.

### Migration order

1. **A3** — add `shipments.challan_purpose`, `shipments.challan_notes`;
   `shipment_documents.cancelled_at`, `cancel_reason`.
2. **A3 backfill** — copy purpose/notes from the live challan onto its consignment; write
   `doc_number` / `doc_date` onto the 7 generated rows from their challan; **recreate the 5
   missing rows for the voided challans** (they have none today) with their numbers, dates and
   cancel reasons.
3. **A3** — swap the unique for the partial one, rewrite the two CHECKs, add the delete guard.
4. **B2, after the code ships** — drop `shipment_documents.delivery_challan_id`, then
   `delivery_challans`. Separate migration for the usual reason: a column dropped in the same
   release as the code that reads it is a deploy-ordering bug waiting to happen.

Nothing about `shipments.challan_number` / `challan_date` changes in this note — they stay as the
free-text record of a challan issued OUTSIDE the system, which is what the column comment already
says they are. Their redundancy with the issued series is real but is a separate cleanup.

## Proposed build order

Mirrors the PO/PI and GRN split, which is what makes it reviewable.

### State as of 2026-11-03 — SHIPPED

Merged to `main` as PR #104 (backend) and its frontend pair, and applied to the shared database.
Everything in the build order below is done.

| | |
|---|---|
| `0201` | `box_count`, `total_weight_kg`, `shipment_type`, `transport_mode` |
| `0202` | the `label` global kind and the `shipping_label` role, plus the kind backfill |
| `0203` | `delivery_challans` retired onto `shipment_documents` |
| `0204` | drops `shipments.packages`, `shipment_documents.delivery_challan_id` and the `delivery_challans` table |
| backfill | `db:backfill-shipment-box-count` — **21 box counts and 62 weights**, run before `0204` destroyed its only source |

Verified against the database rather than the log line, as CLAUDE.md §4 requires: applied rows
226 → 230, all three objects gone, and the box counts still there afterwards (22 multi-box, 64
weighed). `migrations/release-2/` no longer exists — those two drops became `0204`.

**NOT verified: the PDF itself.** `renderHtmlToPdf` needs a browser the build environment does
not have, so the label is proven at the HTML and CSS level only. The layout changed three times
during the day — the `zoom` removal, the page padding, and the slack moving to the bottom — and
none of those has been seen as real PDF bytes. **This is the one thing still outstanding.**

#### Two migration traps this shipped through, both worth keeping

**A new enum value cannot be USED in the transaction that added it.** `0202` adds
`shipping_label`; `0203` named it in a CHECK and the pair failed on the shared database with
*"unsafe use of new value"*. Splitting them into separate FILES does not help — **drizzle's
migrator runs every pending migration in ONE transaction**, so files are not the transaction
boundary. It passed locally only because the three were applied across separate runs. The fix is
`kind::text IN (...)`, which never touches the enum, and it lives in the schema's `check()` so
`db:generate` keeps emitting it.

**`DROP TABLE ... CASCADE` takes the dependent foreign key with it.** `0204` as generated dropped
the table first and then named the FK explicitly, which failed with *"constraint does not
exist"*. Hand-ordered — dependency first, then the table — and `CASCADE` removed, so a reference
added later fails loudly instead of being silently destroyed. Precedent: `0047`, `0081`.

Both were found by running the migrations, not by reading them. The first failed on the shared
RDS and rolled back cleanly, leaving nothing to undo; the second failed on a local copy of it.

#### Migrations now apply from CI

`deploy` needs a `migrate` job, so migration-before-code is enforced by the job graph rather than
by step order. It runs on EC2 in the image being deployed, calls `node dist/scripts/migrate.js`
(the npm script goes through `tsx`, which is pruned out of the runtime image), fetches its own
secret rather than reusing the deploy's `app.env`, and gates on `db-status` either side — which
exits non-zero on exactly one condition: an applied row stamped later than the newest journal
entry, the state where drizzle skips a migration and still reports success.

Its first real run was `0204`, a destructive migration, and it landed cleanly.

#### Changed after the first build, on 2026-11-03

| What | Why |
|---|---|
| `FIT_SCRIPT` deleted; the sticker now IS the page, type scaled by a root em derived from the design width | `zoom` scales an element's LAYOUT box, so the sticker took part in print fragmentation and a sliver paginated onto the next sheet; and `document.fonts.ready.then()` races the renderer, so some renders printed unscaled. The preview never ran the script, which is why only the download was wrong |
| `0.08in` page padding | the sticker's rule ran into the cut edge |
| The slack moved from `.ship-to` to `.facts` | the blank band sat in the middle of the label. Cost, accepted: the barcode no longer sits a fixed height up from the bottom, so it moves with the address length — fine for a hand scanner, not a fixed-position one |
| Both standing hints moved into one popover behind an info icon on the dialog title | they pushed the size picker and the preview down on every open. The invalid-size error stays inline, because an error is not a standing note |
| **Print labels** moved from the consignment header onto the Shipping Labels row of the documents panel | it belongs beside the paper it produces; the header's action bar is now strictly `allowedActions`, as its comment always claimed |
| `RESTRICT_VIOLATION` removed from `src/db/errors.ts` | nothing catches it — see the DO LATER under decision 10. The trigger stays; only the unused constant went |


**Phase 0 is the prerequisite above and has to go first** — every step below reads `box_count`.

| | Step | Where |
|---|---|---|
| ☑ | **0.** Packaging rework: two columns, backfill, then the jsonb dropped | `0201` / backfill / `0204` |
| ☑ | **0.** Its knock-on through schema, DTO, repository and the five frontend components | |
| ☑ | **0b.** The `label` global kind + the `shipping_label` role, seeded and added | migration A2 |
| ☑ | **0b.** A role-to-global-kind map applied at ATTACH, filling only an absent or `other` kind — decision 9 | `orders.documents.repository.ts` |
| ☑ | **0b.** Point `grnLabels` at `label`, and backfill: existing GRN labels, plus the shipment documents that have a file and whose kind is missing or `other` (7 of 13 today; 4 more are unreachable until rendered) | migration A2 |
| ☑ | **0c.** Retire `delivery_challans` — columns, backfill, the partial unique, the rewritten CHECKs, the delete guard — decision 10 | migration A3 |
| ☑ | **0c.** Its knock-on through the challan service and repository; `cancelChallan` stamps instead of deleting | `orders.documents.*`, `orders.challan.ts` |
| ☑ | **0c.** Drop `delivery_challan_id` and the table | `0204` |
| ☑ | Delete `backfill-shipment-box-count.ts` and its `package.json` entry | done — it had run, and `0204` removed the column it reads |
| ☑ | The label's FIELDS for ONE box — pure, no I/O. Takes the shipment and a box index | `shipment.label.ts` |
| ☑ | `SHIPPING_LABEL_TEMPLATE_VERSION`, bumped whenever content or layout moves | same |
| ☑ | The sticker page — `@page` sized, barcode via `barcodeSvg`, fonts via `pdfFontFaces` | `shipment.label.html.ts` |
| ☑ | Render `1..box_count` into ONE PDF, a page per box | same |
| ☑ | Store it with `ensureFiledPdf` — key `shipment-labels/<orgId>/<shipmentId>-<size>.pdf`, global kind `label` (decision 7). `frozen` per 5a: false from both triggers, `dispatchedAt !== null` from the download | `shipment.label.service.ts` |
| ☑ | File the DEFAULT size as a `shipment_documents` row — `kind: 'shipping_label'`, `source: 'generated'`, `doc_number` null (decision 8). Upsert on `(shipment_id, kind)`, which is unique, so the second trigger updates rather than duplicates | same |
| ☑ | Trigger a render on `ready` AND again on `dispatch`, the second AFTER the transition writes the courier details | the transition handler |
| ☑ | Route, controller, Zod request/response, `<feature>.docs.ts` entry | CLAUDE.md §14 — mandatory |
| ☑ | Frontend: **Print labels** on the documents panel's Shipping Labels row, a size picker and a live preview of box 1 | `ShipmentLabelDialog`, `ShipmentDocumentsPanel` |

### SETTLED: one PR — but not one release

All 17 items ship as a single PR. The phases stay as review structure and as the order the commits
go in, not as separate branches.

**The two DROP migrations are the exception, and this is a rollout constraint rather than a
preference.** `B` drops `shipments.packages`; `B2` drops `shipment_documents.delivery_challan_id`
and the `delivery_challans` table. During a rolling deploy the OLD pods are still running and
still read both. Dropping either in the same release as the code that stops reading them takes
down every old pod still serving traffic.

So the shape is:

| Release | Carries |
|---|---|
| **1** | migrations A, A2, A3 + all backfills + every code change. Additive only — the old code keeps working because nothing it reads has gone |
| **2** | migrations B and B2, once release 1 is fully rolled out and nothing reads `packages`, `delivery_challan_id` or `delivery_challans` |

**What actually happened:** one PR, one release. The drops were split onto their own branch
first and then folded back in, because the reason for splitting them had gone — the backfill had
already run against the shared database, so `0204` could no longer destroy data nobody had
copied. What remained was a rolling-deploy window in which the old container reads columns the
migration has removed, and that was accepted on this environment rather than designed around.

On an environment where it would not be acceptable, the split is the answer: land `0204` one
release after the code that stopped reading those columns.

#### The backfill script is TEMPORARY — it has now served its purpose

`src/scripts/backfill-shipment-box-count.ts` and its `db:backfill-shipment-box-count` entry in
`package.json` existed to carry the rows that were written before `box_count` did. **It has run
against the shared database** — 21 box counts and 62 weights — and there is nothing left for it
to find: `box_count` is `NOT NULL DEFAULT 1`, so every row created afterwards already has one.

**It is now a script that cannot run.** `0204` dropped `shipments.packages`, which is the column
it reads from, so it would fail on its first query. That is the strongest possible argument for
deleting it rather than leaving it to rot.

**Both are now deleted.** The shared database had run it, and `0204` removed `shipments.packages`
on the same database, so the script could not have run again even if it were kept.

The check worth repeating anywhere else this is applied: an environment that still has `packages`
and has NOT run the backfill loses those values the moment `0204` lands, and the script that
would have carried them across no longer exists in the tree. Run the backfill from an older
checkout first, or copy the two `UPDATE` statements out of this note's history.

**This is a standing problem, not just ours.** `src/scripts/` already holds **11 `backfill-*` and
3 `repair-*` scripts**, each with a `package.json` entry, and every one of them is a fix for data
that existed at one moment:

```
backfill-component-category     backfill-order-item-uom      repair-cancelled-grn-receipts
backfill-component-msl          backfill-origin-line-components  repair-default-aql-plan
backfill-inward-status          backfill-pcb-line-mpn        repair-org-code-sequences
backfill-material-catalogue     backfill-permissions
backfill-shipment-box-count     backfill-shipment-stock      backfill-system-bins
```

The `seed-*` scripts beside them are a different kind of thing and **stay**: they are idempotent,
they run on every new environment, and they are how a fresh database gets its reference data. A
backfill is not that. It is a migration with a `--apply` flag, and it should have a migration's
lifetime.

Nothing in this note proposes cleaning up the other fourteen — that is somebody's afternoon and a
separate PR. The rule it sets is only for the one it adds: **a backfill ships, runs, and leaves.**

**Kept as review structure:** 0c depends on 0b's CHECK rewrite — both touch the same two
constraints, so they are one migration's worth of work and the commits should not be separated.
0b is the part worth landing even if everything else slips: it is additive and corrects real data
whether or not the label is built, since only 2 of 13 shipment documents are filed correctly
today.

**One PDF of N pages, not N files.** A warehouse prints the set in one go, and one key per
shipment keeps `ensureFiledPdf`'s reuse working — N files would each need their own row and their
own staleness check for no gain.

---

## What is NOT in this document

- **Item 1**, the required-document gate before dispatch. Related, separately designed.
- **Pick list** and **QC before dispatch**, both marked "to be discussed" on the ticket and both
  confirmed out of scope for this branch. QC in particular would have to decide whether it
  reuses the inbound IQC module (`iqc_tasks`, `iqc_audit_logs`) or is new.

### Open: what "packaging type" means — the one thing blocking item 3

Item 3 is in scope, but its third field has never been defined, and phase 0 may already have
built it. Two readings:

| Reading | Then | Consequence |
|---|---|---|
| **It IS the box count** — "how is this consignment packed?" | `box_count` from phase 0 already answers it | item 3 is **done**; no column, no migration |
| **It is the CONTAINER KIND** — carton, pallet, crate, drum, envelope | a new enum column on `shipments` | a fourth column in migration A, a fourth field on the three write sites, and a decision about whether it is per consignment or per box |

The second reading is the likelier one — `box_count` answers *how many*, not *what kind* — and it
is also the one that costs something, so it should not be assumed. Note the interaction with
decision 1: the label prints "Box 2 of 5", and if containers can differ per box then the count
alone stops describing the consignment, which reopens the per-box dimensions question that
decision 1 deliberately closed.

**Needed before migration A is generated**, because it decides whether A carries three new
columns or four.
