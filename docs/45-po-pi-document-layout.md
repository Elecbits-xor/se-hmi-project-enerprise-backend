# 45 — PO / PI document layout

What the printed sheet looks like **today**, before any change. Drawn from
`src/features/po-pi/po-pi.document.html.ts` (the markup and CSS) and
`src/features/po-pi/po-pi.document.ts` (the data it is given).

Every value below is filled in — the real sheet prints an em dash `—` for an absent field, and
drops whole blocks when they are empty (see **What disappears** at the end).

---

## Where it comes from

| File | Owns |
|---|---|
| `po-pi.document.ts` | `buildPoPiDocument()` — turns an agreement + accepted quote into `PoPiDocument`. Pure, no I/O |
| `po-pi.document.html.ts` | `renderPoPiDocumentHtml()` — that object as one self-contained HTML string |
| `po-pi.document.service.ts` | reads the quote, calls the two above, renders to PDF, stores it |

A4, `@page { size: A4; margin: 12mm 10mm }`. Body font is the embedded mono face at **8pt**;
the line table drops to 7.5pt. Everything is inline — no stylesheet link, no web font, no remote
image — because a renderer that has to fetch something can fail halfway and emit a half-styled
document that both parties have signed.

`PO_PI_DOCUMENT_TEMPLATE_VERSION = 2`. It is part of the stored file's hash, so bumping it makes
an agreement still in flight pick up the new sheet on its next download while an accepted one
keeps the paper that was agreed.

---

## Page 1 — Purchase Order

```
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ ACME ELECTRONICS PVT LTD                                                            PO NO.    │  ← .masthead
│ PURCHASE ORDER                                                               ACME/PO/2026/014 │    eyebrow 7pt upper
│                                                                                               │    title 13pt bold upper
├───────────────────────────────────────────────────────────────────────────────────────────────a
│ Supplier: Elecbits Technologies LLP · Project: Gateway Rev-C                                  │  ← .meta 8pt, names bold
│ Buyer: Acme Electronics Pvt Ltd                                                               │    .muted 7.5pt grey
│                                                                                               │
│ Line  Material      MPN / Component Type   Qty   UOM   Supplier Packaging  Unit Price  Amount │  ← thead, 1px rule under
│ ───────────────────────────────────────────────────────────────────────────────────────────── │
│  1    Resistor      RC0603FR-0710KL        500   pcs   Cut Tape              ₹0.42    ₹210.00 │
│                     RO-Res-0000009                                                            │  ← .ipn 7pt grey, under MPN
│  2    Capacitor     GRM188R71H104KA93D    1000   pcs   Reel                  ₹1.10  ₹1,100.00 │
│  3    Connector     53048-0210             200   pcs   Tube                  ₹8.75  ₹1,750.00 │
│ ───────────────────────────────────────────────────────────────────────────────────────────── │  ← .rule-top on summary
│ 3 Component Types                1700 pcs         Subtotal                          ₹3,060.00 │  ← bold
│                                                   GST                                 ₹550.80 │
│                                                   ─────────────────────────────────────────── │
│                                                   Total                             ₹3,610.80 │  ← bold, rule above both
├═══════════════════════════════════════════════════════════════════════════════════════════════E
│ BILL TO                      SHIP TO                                                          │  ← .parties, flex, gap 18pt
│ Acme Electronics Pvt Ltd     Acme Plant 2                                                     │    title 7pt upper grey
│ Acme Electronics             Acme Electronics Pvt Ltd                                         │    name 8pt bold
│ Plot 14, Phase II            Gate 3, MG Road                                                  │    lines 7.5pt
│ Electronic City              Bengaluru, Karnataka, 560064                                     │
│ Bengaluru, Karnataka, 560100 IN                                                               │
│ IN                           Harsh Vardhan · 9876543210                                       │
│ accounts@acme.example        Receiving bay opens 09:00                                        │
│ 9000000000                                                                                    │
│                                                                                               │
│ MATERIAL HANDLING REQUIREMENTS                                                                │  ← .section-title, rule under
│ ───────────────────────────────────────────────────────────────────────────────────────────── │
│ Line 1 — RC0603FR-0710KL                                                                      │  ← .handling-head 7.5pt bold
│ MSL: 1 · RoHS: RoHS Compliant                                                                 │  ← .handling-fields 7pt
│                                                                                               │
│ Line 2 — GRM188R71H104KA93D                                                                   │
│ MSL: ___________ · RoHS: RoHS Compliant                                                       │  ← .write-in rule when null
│                                                                                               │
│ Buyer Tax ID: GSTIN 29AABCA1234F1Z5                                                           │  ← .terms 9pt, labels bold
│ Required Documents: Invoice , Delivery Challan                                                │
│ Status: Issued — awaiting supplier acceptance                                                 │
└───────────────────────────────────────────────────────────────────────────────────────────────┘
```

## Page 1 — Proforma Invoice

Same sheet. Four differences, all driven by `kind === 'pi'`:

```
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ ACME ELECTRONICS PVT LTD                                                            PI NO.    │  ① numberLabel
│ PROFORMA INVOICE                                                             ACME/PI/2026/014 │  ① title + reference
├───────────────────────────────────────────────────────────────────────────────────────────────┤
│ Supplier: Elecbits Technologies LLP · Project: Gateway Rev-C                                  │
│ Buyer: Acme Electronics Pvt Ltd                                                               │
│                                                                                               │
│ Line  Material      MPN / Component Type   Qty   UOM   Supplier Packaging  Unit Price  Amount │
│ ───────────────────────────────────────────────────────────────────────────────────────────── │
│  1    Resistor      RC0603FR-0710KL        500   pcs   Cut Tape              ₹0.42    ₹210.00 │  ② no .ipn line
│  2    Capacitor     GRM188R71H104KA93D    1000   pcs   Reel                  ₹1.10  ₹1,100.00 │
│  3    Connector     53048-0210             200   pcs   Tube                  ₹8.75  ₹1,750.00 │
│ ───────────────────────────────────────────────────────────────────────────────────────────── │
│ 3 Component Types                1700 pcs         Subtotal                          ₹3,060.00 │
│                                                   GST                                 ₹550.80 │
│                                                   Total                             ₹3,610.80 │
├═══════════════════════════════════════════════════════════════════════════════════════════════┤
│ BILL TO                  SHIP TO                   SELLER                                     │  ③ third column
│ Acme Electronics Pvt Ltd Acme Plant 2              Elecbits Technologies LLP                  │
│ Acme Electronics         Acme Electronics Pvt Ltd  Elecbits                                   │
│ Plot 14, Phase II        Gate 3, MG Road           Padaov Chowk, Sector 44                    │
│ Electronic City          Bengaluru, Karnataka,     Gurgaon, Haryana, 122003                   │
│ Bengaluru, Karnataka,    560064                    IN                                         │
│ 560100                   IN                        billing@elecbits.example                   │
│ IN                       Harsh Vardhan · 987654…   9811111111                                 │
│ accounts@acme.example    Receiving bay opens…                                                 │
│ 9000000000                                                                                    │
│                                                                                               │
│                                                                                               │  ④ no handling section
│ Buyer Tax ID: GSTIN 29AABCA1234F1Z5                                                           │
│ Required Documents: Invoice , Delivery Challan                                                │
│ Status: Proforma invoice issued                                                               │
└───────────────────────────────────────────────────────────────────────────────────────────────┘
```

| # | Difference | Why |
|---|---|---|
| ① | `Proforma Invoice` / `PI No.` / the PI reference | `PO_PI_DOCUMENT_COPY.piTitle`, `piNumberLabel`, `poPiInvoiceReference()` |
| ② | No buyer part code under the MPN | The buyer's internal code is not the seller's to state on an invoice they raise |
| ③ | A third **Seller** column | `sellerBillingSnapshot`, read by the same narrower as Bill To. Always null on a PO |
| ④ | No handling section | Handling is the buyer's instruction to the seller; the seller's own invoice does not repeat it back |

Both are still reachable on screen — the agreement view is shared, so a vendor asked to print the
buyer's code on the box can see it.

---

## Last page — Terms & Conditions

`page-break-before: always`, so it is always its own sheet.

```
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ ATTACHED TO PURCHASE ORDER ACME/PO/2026/014                                         PO NO.    │  ← eyebrow / numberLabel
│ TERMS & CONDITIONS                                                           ACME/PO/2026/014 │  ← repeats the reference
├───────────────────────────────────────────────────────────────────────────────────────────────┤
│ Standard Purchase Terms v3 · Effective 12 Jan 2026                                            │  ← .terms-subtitle 7.5pt
│                                                                                               │
│ 1. DEFINITIONS                                                                                │  ← .terms-body, stored HTML
│    "Goods" means the items described in the purchase order to which these…                    │    h1/h2 8pt bold upper
│                                                                                               │    7.5pt, line-height 1.6
│ 2. DELIVERY                                                                                   │
│    2.1 Time is of the essence. The Supplier shall deliver on the date stated…                 │    ol/ul indented 14pt
│    2.2 Partial deliveries require the Buyer's prior written consent.                          │
│                                                                                               │
│ 3. INSPECTION AND REJECTION                                                                   │
│    …                                                                                          │
└───────────────────────────────────────────────────────────────────────────────────────────────┘
```

The header repeats the document number because a loose page has to say what it belongs to.

**Each paper prints its issuer's terms** — the buyer's set on the PO, the seller's on the PI.

⚠️ `terms.content` is interpolated as **HTML, not escaped**. It is stored markup that `org-terms`
sanitised on write to a tag allowlist with no attributes, and that allowlist is the only control
making this safe. Every other interpolated value on the sheet goes through `escapeHtml`.

---

## Column and block reference

### Line table

| Column | Source | Alignment |
|---|---|---|
| Line | row index + 1 | left |
| Material | `line.material` | left |
| MPN / Component Type | `line.partNumber`, with `line.materialCode` on a second line beneath | left, `word-break: break-all` |
| Qty | `line.quantity` | **right** |
| UOM | `line.uom` — `pcs` for components, `ea` for services | left |
| Supplier Packaging | `line.packaging` | left |
| Unit Price | `money(line.unitPrice)` | **right**, nowrap |
| Amount | `money(line.amount)` | **right**, nowrap |

The header repeats on every page a long BOM spills onto (`thead { display: table-header-group }`)
and no row is ever split (`tr { page-break-inside: avoid }`).

### Summary rows

| | With tax | Without tax |
|---|---|---|
| Row 1 | `3 Component Types` · `1700 pcs` · `Subtotal` · amount | same, but the label cell is blank and the amount is the **total** |
| Row 2 | `GST` · amount | — |
| Row 3 | `Total` · amount, bold, rule above | — |

With no tax the summary row carries the total outright: a "Subtotal" equal to the total with a
zero GST line under it is two rows saying one thing.

The tax is derived by **subtraction** (`total − subtotal`), never recomputed from a rate — both
numbers arrive already rounded, per line, in the order checkout rounds in. The label is a bare
`GST` with no percentage, because fabrication's rate lives on the offer and sourcing's is per
line: a BOM legitimately spans tariff headings, so there is no single rate the paper could state.

### Party blocks

Flex columns, equal width, 18pt gap, under a 2pt rule.

| Block | Source | Lines printed in order |
|---|---|---|
| Bill To | `billingSnapshot` | legal name *(heading)*, trade name (only if different), line1, line2, `city, state, postalCode`, country, email, phone |
| Ship To | `shippingSnapshot` | label ∥ companyName ∥ contactName *(heading)*, companyName, line1, line2, `city, state, postalCode`, country, `contactName · contactPhone`, details |
| Seller | `sellerBillingSnapshot` — **PI only** | same shape as Bill To |

A null party prints `Not recorded` rather than an empty box.

### Terms block (under the table, not the T&C page)

One paragraph per row, pairs joined by ` · `, labels bold, 9pt:

```
Buyer Tax ID: GSTIN 29AABCA1234F1Z5
Required Documents: Invoice , Delivery Challan
Status: Issued — awaiting supplier acceptance
Rejection Note: Lead time unacceptable for line 3
```

Only what has **happened** is printed — an acceptance line on a PO nobody has answered would be a
blank waiting to be read as a signature. There is no delivery-terms line: it was the ship-to
address flattened onto one row, and the Ship To block already prints it in full.

### Handling (PO only)

One paragraph per component line that has any, `MSL` and `RoHS`, joined by ` · `. A field with no
value prints a **blank rule** (`.write-in`, 70pt, underlined) rather than a dash — the reasoning
being a printed paper a handler writes on at the bench, where a rule says "fill this in" and a
dash says "nothing to say".

---

## What disappears when data is missing

| Absent | Result |
|---|---|
| Accepted quote | **The whole line table is replaced** by: *"The accepted quote is no longer attached to this agreement, so no lines are printed."* |
| `tax` is null or 0 | GST and Total rows gone; the summary row carries the total |
| `projectName` | the ` · Project: …` fragment is dropped from the Supplier line |
| `materialCode` | no second line under the MPN — true of most documents |
| A party snapshot | that column prints `Not recorded` |
| Every line's handling | the whole Material Handling section is omitted |
| `terms` rows | the block is omitted |
| `termsAndConditions` | **no second page at all** |
| Any single field | `—` (em dash) |

---

## Status labels

`Status:` prints one of these, from `PO_PI_DOCUMENT_STATUS_LABELS`:

| Status | Prints |
|---|---|
| `po_issued` | Issued — awaiting supplier acceptance |
| `po_accepted` | Accepted by supplier |
| `pi_issued` | Proforma invoice issued |
| `pi_accepted` | Approved |
| `po_rejected` | Rejected by supplier |
| `pi_rejected` | Proforma invoice rejected |

---

# Proposed layout

Changes requested so far. **Not built** — this is the target to review before any code moves.

| # | Change | Applies to |
|---|---|---|
| 1 | Tax IDs move into the party blocks | PO + PI |
| 2 | Drop the hardcoded `Required Documents` line | PO + PI |
| 3 | Remove the company name from the masthead | PO + PI |
| 4 | Buyer on the left, seller on the right | PO + PI |
| 5 | `Supplier Packaging` → `Packaging` | PO + PI |
| 6 | Print uom + packaging on **every** service, not just components | PO + PI |
| 7 | Box build prints its sub-lines, grouped by category | PO + PI |
| 8 | Handling section removed; `MPN / Component Type` → `Part Details`, carrying MSL / RoHS | PO + PI |
| 9 | `Material` column removed — `Part Details` becomes the one identity column | PO + PI |
| 10 | Print `make` and `description` — already carried, dropped by the document's narrowing | PO + PI |
| 11 | `IPN` becomes its own column, between `Line` and `Part Details` | **PO only** |
| 12 | Two delivery dates on the agreement — the buyer's required, the vendor's committed | PO + PI |
| 13 | Date code / shelf life / CoC on the BOM line — **component sourcing only** | PO + PI |

## Change 1 — tax IDs move into the party blocks

Today `Buyer Tax ID` sits in the terms block at the very bottom, three blocks away from the
billing address it identifies. A tax id IS part of a billing identity — it belongs under the
name and address it belongs to, which is also where a reader looks for it.

| | Today | Proposed |
|---|---|---|
| Buyer tax id | terms block, bottom of the sheet | last line of the **Bill To** block |
| Seller tax id | **never printed** | last line of the **Seller** block (PI only) |

### A PO has no seller tax id

`issuePo` freezes `buyerTaxId` / `buyerTaxIdType`. `issuePi` freezes `sellerTaxId` /
`sellerTaxIdType` — a separate step, taken by the vendor later. At PO time the seller's tax
identity does not exist yet, and the PO has no Seller block to put it in either.

That is not a gap to fill. A purchase order is the buyer's paper. The seller's registered
identity is what the seller asserts when they raise the PI, and asserting it on their behalf
would be the buyer printing a claim that is not theirs to make.

**Buyer tax id on both papers, seller tax id on the PI only.**

## Change 2 — drop the Required Documents line

`Required Documents: Invoice , Delivery Challan` is a hardcoded constant
(`PO_PI_DOCUMENT_COPY.requiredDocuments`). Nothing sets it, nothing can change it, and it prints
identically on every sheet — so it carries no information and reads as boilerplate that happens
to live in the data layer. It also has a stray space before the comma.

A buyer who wants to require specific documents writes that into their terms & conditions, which
is already attached, already theirs to edit, and already the part of the paper that states
obligations.

## Change 3 — the masthead loses the company name

The eyebrow above the title printed `document.buyerName` on **both** papers — so a proforma
invoice, which the seller raises, was headed by the buyer's name. The masthead now carries the
document type and nothing else; who the parties are is the next block's job, and it says it
properly.

| | Today | Proposed |
|---|---|---|
| Masthead left | `ACME ELECTRONICS PVT LTD` *(eyebrow)* over `PURCHASE ORDER` | the **project name** as the eyebrow, over `PURCHASE ORDER` (see change 4) |
| Masthead right | `PO NO.` over `ACME/PO/2026/014` | unchanged |

## Change 4 — buyer left, seller right

The meta block read as two stacked sentences — `Supplier: … · Project: …` then `Buyer: …` — with
the supplier first on the buyer's own purchase order, and the project tacked onto the supplier
line with a middle dot.

Split into two columns: **buyer on the left, seller on the right**, each on its own side of the
sheet, mirroring how the party blocks below are laid out.

The project is neither party's, so it leaves the meta block entirely and takes the eyebrow slot
the company name vacated — the very top of the sheet, above the document type. It is the first
thing a reader needs to place the paper, and it is the one fact on the masthead that is not
about who is transacting.

## Change 5 — `Supplier Packaging` → `Packaging`

The heading is wrong about its own column. It reads `Supplier Packaging`, which names
`bom_quote_offers.supplier_packaging` — the distributor's verbatim wording, "Digi-Reel®", "Cut
Tape (CT)". The column does not print that. It prints the **catalogue snapshot**:

```
po-pi.document.ts:424    packaging: asText(row.packaging?.name)
```

`row.packaging` is the frozen `{ id, code, name }` from `global_packagings`, and `.name` is the
catalogue's own word — `Reel`, `Cut Tape`, `Tube`. Nothing on this sheet reads
`supplier_packaging` at all.

So the heading becomes **`Packaging`**: shorter, and true of what is underneath it.

### Where the value comes from, per service

`po-pi.quote-source.ts` builds one `costBreakdown` per service and every one of them carries the
snapshot through:

| Service | Cost line source | `packaging` passed |
|---|---|---|
| Component sourcing | `bom_quote_offers` | ✅ `l.packaging` |
| Fabrication | fab offer `cost_breakdown` | ✅ `l.packaging` |
| Assembly | assembly offer `cost_breakdown` | ✅ `l.packaging` |
| Box build | one row per cost CATEGORY | ❌ `null` — the sub-lines each have their own, so there is no single one to state |

### ⚠️ Fab and assembly packaging is carried in and then dropped

`documentLines` reads `packaging` in the **`unitType === 'component'`** branch only. Every other
row falls through to the service branch, which hardcodes it:

```
po-pi.document.ts:436    packaging: null,
```

So a fabrication or assembly line arrives at the document builder with a real catalogue snapshot
on it and the sheet prints a dash. Box build is the only one that genuinely has nothing to print.

**Decided: the check goes.** See change 6.

## Change 6 — drop the `unitType === 'component'` gate

`documentLines` reads `uom` and `packaging` only when `unitType === 'component'`. Everything
else falls to the service branch, which hardcodes a literal unit and a null packaging:

```
po-pi.document.ts:434    uom: PO_PI_DOCUMENT_COPY.serviceUom,   // 'ea'
po-pi.document.ts:436    packaging: null,
```

Both services' quote offers carry real snapshots. A fab line quoted per board in `nos`, against
a catalogue row, prints `ea` and a dash.

**The rule becomes: if the offer has a uom or a packaging, the paper prints it.** No branch on
service, no literal `'ea'` — the quote already states what the line is counted in and supplied
as, and the document's job is to carry that through, not to re-decide it.

`PO_PI_DOCUMENT_COPY.componentUom` / `serviceUom` become a fallback for a line that genuinely
has no snapshot, not the normal path.

## Change 7 — box build prints sub-lines, not categories

### Verified: the shapes are the same

Checked field by field against the schemas:

| | `boxbuild_quote_lines.cost_breakdown` | `AssemblyCostLine` | `FabCostLine` |
|---|---|---|---|
| `uom` | `QuoteUomSnapshot` (required) | same | same |
| `packaging` | `QuotePackagingSnapshot \| null` | same | same |
| `label`, `quantity` | ✓ | ✓ | ✓ |
| `sourcedUnitCost`, `landedUnitCost` | ✓ | ✓ | fab adds `freight`, `insurance` |
| `marginBps`, `quotedUnitPrice` | ✓ | ✓ | ✓ |
| `taxCode?`, `amortization`, `description?` | ✓ | ✓ | ✓ |

Box build's `QuoteCostLine` is **identical to `AssemblyCostLine`**. Fab is a superset — it adds
the MCMA logistics fields, and shares everything the paper reads.

### The structural difference

| | Shape |
|---|---|
| Fab / assembly | offer → **one** `cost_breakdown[]` → one printed row per cost line |
| Box build | offer → **N category rows** (`boxbuild_quote_lines`, one per `line_kind`) → **each** with its own `cost_breakdown[]` |

Box build is one level deeper, which is why the resolver collapses it: one row per category,
`quantity: 1`, `uom: null`, `packaging: null`, amount = the category's `total_quoted_amount`.

So a box build PO states `Pcb Assembly — 1 — ₹15,181.92` and nothing about what is in it, while
the sub-lines underneath carry a real unit, a real packaging and a real per-unit price.

### Flattening is arithmetically safe — checked against the data

Every category's sub-lines sum **exactly** to its total:

| Sub-lines per category | Categories | Worst `total − Σ(quotedUnitPrice × quantity)` |
|---|---|---|
| 1 | 153 | `0.00` |
| 2 | 19 | `0.00` |

So the printed rows add up to the printed total with no reconciling row. (Measured on a restored
copy of the shared database, 172 category rows.)

### Proposed

Flatten to one row per **sub-line**, carrying its category so the paper can group them — which
is what you suggested: return the category on each `costBreakdown` entry.

| Option | Reads as |
|---|---|
| **Group header row per category** *(drawn below)* | A rule and the category name, then its sub-lines. Closest to how a quote is read |
| A `Category` column | Repeats the category on every row; costs a column on an already wide table |

With this, box build stops being the odd one out: all four services print one row per cost line,
each with its own uom and packaging.

## Change 8 — handling folds into `Part Details`

The Material Handling Requirements section is a separate block at the bottom that re-states
`Line 1 — RC0603FR-0710KL` before saying `MSL: 1 · RoHS: RoHS Compliant`. The reader has to
match line numbers back up to the table to use it.

Put the values in the line instead, and rename the column so it fits every service:

| | Today | Proposed |
|---|---|---|
| Column heading | `MPN / Component Type` | **`Part Details`** |
| Cell holds | MPN, with the buyer part code beneath | MPN / label, buyer part code, **MSL · RoHS** |
| Bottom of sheet | `MATERIAL HANDLING REQUIREMENTS` block | gone |

`Part Details` is true of all of them — an MPN on an electrical line, a material name on an
`other` BOM, a humanised cost type on fab, assembly and box build — where
`MPN / Component Type` named two of those and fit neither service.

### ⚠️ What is lost: the write-in rule

Handling printed a **blank underline** for a null MSL, on purpose: a printed paper the handler
fills in at the bench, where a rule says "write here" and a dash says "nothing to say". A 70pt
rule does not fit inside a table cell.

| Option | Consequence |
|---|---|
| **Omit when absent** *(drawn below)* | The cell just says less. The write-in affordance is gone |
| Print a short dash | Same, but states "unknown" rather than staying silent |
| Keep handling as a section **and** show values in the column | Both, but the duplication is what this change removes |

Worth a decision: the write-in was deliberate, and dropping it is a real change to how the
printed PO is used at goods-in.

---

## Page 1 — Purchase Order (proposed, by FIELD)

Field names rather than sample values, so every cell says where its value comes from. `{n}` is
the row index + 1; `{unitPrice}` and `{amount}` are `money(line.unitPrice)` / `money(line.amount)`,
bound to `document.currency`.

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ {document.projectName}                                                                                                                                          {document.numberLabel} │
│ {document.title}                                                                                                                                                  {document.reference} │
├────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ BUYER                                                                  SELLER                                                                                                          │
│ {document.buyerName}                                                   {document.supplierName}                                                                                         │
│                                                                                                                                                                                        │
│ Line  IPN                   Part Details                               Qty              UOM         Packaging         Date Code               CoC             Unit Price        Amount │  ◀ two new columns
│ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ {n}   {line.materialCode}   {line.partNumber}                          {line.quantity}  {line.uom}  {line.packaging}  {dateCodeMaxAgeMonths}  {cocRequired}  {unitPrice}      {amount} │
│                             {line.make} · {line.description}                                                                                                                           │
│                             MSL {line.msl} · RoHS {line.rohsStatus}                                                                                                                    │
│                             Shelf life ≥ {minShelfLifeRemainingPct}% remaining                                                                                                         │  ◀ line 4 — change 13
│ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ {document.lineSummary}      {document.quantitySummary}                 Subtotal                                                                                    {document.subtotal} │
│                                                                        {document.taxLabel}                                                                              {document.tax} │
│                                                                       ──────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│                                                                        Total                                                                                          {document.total} │
├════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════┤
│ BILL TO                                          SHIP TO                                                                                                                               │
│ {document.billTo.name}                           {document.shipTo.name}                                                                                                                │
│ {document.billTo.lines[]}                        {document.shipTo.lines[]}                                                                                                             │
│ {poPiTaxLine(billingSnapshot.taxId, .taxIdType)}                                                                                                                                       │
│                                                                                                                                                                                        │
│ Required Delivery: {agreement.requiredDeliveryDate}                                                                                                                                    │  ◀ change 12
│ Status: {PO_PI_DOCUMENT_STATUS_LABELS[agreement.status]}                                                                                                                               │
│ Rejection Note: {agreement.poRejectionNote}                                                                                                                                            │  ◀ only when present
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### The `Part Details` stack

Three lines, each dropped when its value is null — so a line with no description and no
compliance data is one line tall.

| Line | Holds | Source |
|---|---|---|
| 1 | `line.partNumber` | sourcing: `coalesce(components.mpn, raw_mpn, item_name)` · services: the cost line's `label` |
| 2 | `line.make` · `line.description` | `coalesce(bom_line_items.manufacturer_hint, components.manufacturer)` · `coalesce(bom_line_items.description_hint, components.description)` |
| 3 | `MSL {line.msl}` · `RoHS {line.rohsStatus}` | the seller's claim falling back to the catalogue · the catalogue part's |
| 4 | `Shelf life ≥ {pct}% remaining` | `bom_line_items.min_shelf_life_remaining_pct` — change 13, sourcing only, PO only |

#### MSL has THREE states, and the sheet must say three different things

`global_msl_levels` carries `msl-not-applicable` / **"Not Applicable"** as an active row beside
MSL 1–6. So `NA` is a classification — *this part has no moisture sensitivity* — not a blank.
Both states occur in the data:

| `components.msl_level_id` | Parts | Means | Prints |
|---|---|---|---|
| `MSL 1` … `MSL 6` | 224 | classified, moisture-sensitive | the level |
| **`Not Applicable`** | 15 | classified, **not** moisture-sensitive | `NA` |
| **`null`** | **52** | never classified, or the part never resolved to a catalogue entry | **a write-in rule** |

Collapsing the last two into one silence is exactly what the existing comment in
`po-pi.document.ts` forbids — *"a part that never resolved to a catalogue entry gets blanks
rather than a guess — on a document both sides sign, an absent fact must read as absent."* At 52
of 292 components, that is not a corner case.

So the write-in survives change 8; it just has to fit a table cell. A 70pt `.write-in` rule does
not, so inside `Part Details` it becomes something narrower — `MSL ______`.

**Manufacturer and description are not new columns.** They go on line 2 because they qualify
the identity on line 1 rather than standing beside it, and because the table is already eight
columns wide with IPN added. Both already reach `PoPiCostLine` — only the document's `CostLine`
narrowing drops them, which is change 10.

For fab, assembly and box build, line 1 is the cost line's `label` and line 2 is its
`description`. There is no line 3: `msl` and `rohsStatus` are `SERVICE_LINE_DEFAULTS` nulls.

### Change 11 — `IPN` as its own column

`line.materialCode`, between `Line` and `Part Details`. It was stacked under the MPN because a
column would have been blank on most documents; its own column is clearer where part codes are
used, at the cost of one more column to hide when they are not.

**Hiding a column is not free.** The summary row's colspans are literal today
(`colspan="3"`, `colspan="5"`, `colspan="2"` in `lineTable`). Any column that appears
conditionally makes those computed — which is exactly the reason the original author put the
code under the MPN instead. Same applies to hiding `Packaging` on a document where no line has
one.

## Page 1 — Proforma Invoice (proposed, by FIELD)

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ {document.projectName}                                                                                                  {document.numberLabel} │
│ {document.title}                                                                                                          {document.reference} │
├────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ BUYER                                                                  SELLER                                                                  │
│ {document.buyerName}                                                   {document.supplierName}                                                 │
│                                                                                                                                                │
│ Line  Part Details                                                     Qty              UOM         Packaging          Unit Price       Amount │  ◀ no IPN column at all
│ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ {n}   {line.partNumber}                                                {line.quantity}  {line.uom}  {line.packaging}  {unitPrice}     {amount} │
│       {line.make} · {line.description}                                                                                                         │
│ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ {document.lineSummary}      {document.quantitySummary}                 Subtotal                                            {document.subtotal} │
│                                                                        {document.taxLabel}                                      {document.tax} │
│                                                                       ──────────────────────────────────────────────────────────────────────── │
│                                                                        Total                                                  {document.total} │
├════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════┤
│ BILL TO                                          SHIP TO                                          SELLER                                       │
│ {document.billTo.name}                           {document.shipTo.name}                           {document.seller.name}                       │
│ {document.billTo.lines[]}                        {document.shipTo.lines[]}                        {document.seller.lines[]}                    │
│ {buyer taxId}                                                                                     {seller taxId}                               │  ◀ both NEW
│                                                                                                                                                │
│ Status: {PO_PI_DOCUMENT_STATUS_LABELS[agreement.status]}                                                                                       │
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

The PI drops the **IPN column entirely** rather than printing it empty: `materialCode` is nulled
for every line on a PI — the buyer's internal code is not the seller's to state on an invoice
they raise — so a column that can never hold a value does not earn its width.

It also drops `Part Details` lines 3 and 4 and the `Date Code` / `CoC` columns, for the reason
the handling section went: MSL, RoHS, the date-code limit, the shelf-life floor and the CoC
demand are all the buyer's instructions, and the seller's own invoice does not echo them back.

## Page 1 — Box Build (proposed, by FIELD)

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ {document.projectName}                                                                                                  {document.numberLabel} │
│ {document.title}                                                                                                          {document.reference} │
├────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ BUYER                                                                  SELLER                                                                  │
│ {document.buyerName}                                                   {document.supplierName}                                                 │
│                                                                                                                                                │
│ Line  Part Details                                                     Qty              UOM         Packaging          Unit Price       Amount │
│ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ {line_kind, title-cased}                                                                                                                       │  ◀ group header — change 7
│ {n}   {subline.label}                                                  {subline.quantity{subline.uom{subline.pac{quotedUnitPrice}     {amount} │
│       {subline.description}                                                                                                                    │
│ ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────── │
│ {document.lineSummary}      {document.quantitySummary}                 Subtotal                                            {document.subtotal} │
│                                                                        {document.taxLabel}                                      {document.tax} │
│                                                                       ──────────────────────────────────────────────────────────────────────── │
│                                                                        Total                                                  {document.total} │
├════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════┤
│ … parties and status as on the PO …                                                                                                            │
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## `Material` and `Part Details` — what each service puts there

Traced through `po-pi.quote-source.ts` (which builds `costBreakdown` per service) and
`documentLines` in `po-pi.document.ts` (which maps a cost line to a printed row).

`documentLines` has exactly two branches, decided by `unitType`:

| Branch | `material` | `partNumber` → Part Details |
|---|---|---|
| `unitType === 'component'` | the **literal** `'Component'` | `row.label` |
| anything else | `row.label` | `humaniseUnitType(row.unitType)` |

So what lands in each column depends on what the resolver put in `label` and `unitType`:

| Service | `unitType` | `label` |
|---|---|---|
| Component sourcing | `'component'` (hardcoded) | `l.mpn` |
| Fabrication | `l.uom.symbol` — e.g. `nos` | `l.label` (the cost line's own label) |
| Assembly | `l.uom.symbol` | `l.label` |
| Box build | `l.lineKind` — e.g. `pcb_assembly` | `lineKind`, title-cased |

### Today

| Service / BOM type | Material prints | Part Details prints | Source of the Part Details value |
|---|---|---|---|
| Sourcing — **electrical** | `Component` | `RC0603FR-0710KL` | `coalesce(components.mpn, bom_line_items.raw_mpn, bom_line_items.item_name)` |
| Sourcing — **mechanical** | `Component` | `53048-0210` | same coalesce — resolves to the catalogue MPN |
| Sourcing — **other** | `Component` | `Isopropyl alcohol 99%, 5 L` | same coalesce — falls through to `item_name`, because a material has no MPN |
| Fabrication | `Bare boards — jlcpcb` | `Nos` | `humaniseUnitType(uom.symbol)` |
| Assembly | `SMT assembly` | `Nos` | `humaniseUnitType(uom.symbol)` |
| Box build | `Pcb Assembly` | `Pcb assembly` | `humaniseUnitType(lineKind)` — the same field as Material |

Plus, on sourcing lines only, the buyer part code prints under the MPN from `l.materialCode`,
and MSL / RoHS print in the handling block from `l.msl` and `l.rohsStatus`.

### Three things that fall out of reading it

1. **`Material` is a literal on every sourcing line.** All three BOM types print `Component`,
   including `other` — where the line is a material bought by name and is not a component at
   all. The BOM type never reaches the document; `PO_PI_DOCUMENT_COPY.componentMaterial` is a
   constant.
2. **Fab and assembly print the UNIT in Part Details.** `humaniseUnitType(uom.symbol)` gives
   `Nos`. Once change 6 makes the UOM column print the real unit, the same word appears twice on
   one row.
3. **Box build prints the same value twice.** `label` is `lineKind` title-cased and `unitType`
   IS `lineKind`, so Material reads `Pcb Assembly` and Part Details reads `Pcb assembly` — the
   same words, differing only in where the capitals fall.

### Proposed — change 9: the `Material` column goes

Reading the table above, `Material` earns its width on none of the seven cases. It is a constant
on all three sourcing types, and on the three services it holds the row's name while
`Part Details` holds a restatement of the unit or the category. One of the two columns is doing
nothing, and it is not the one named for identity.

**So `Material` is removed and `Part Details` becomes the single identity column.**

| Service / BOM type | Part Details holds | From |
|---|---|---|
| Sourcing — electrical | MPN, buyer part code, `MSL · RoHS` | `coalesce(components.mpn, raw_mpn, item_name)`, `materialCode`, `msl` / `rohsStatus` |
| Sourcing — mechanical | MPN, buyer part code, `MSL · RoHS` | same |
| Sourcing — other | item name, buyer part code, `RoHS` where known | same coalesce, falling through to `item_name` |
| Fabrication | the cost line's `label`, its `description` beneath | `FabCostLine.label` / `.description` |
| Assembly | the cost line's `label`, its `description` beneath | `AssemblyCostLine.label` / `.description` |
| Box build | the sub-line's `label`, its `description` beneath; the **category** is the group header | `QuoteCostLine.label` / `.description`, `line_kind` |

### What this settles

| | Was open | Now |
|---|---|---|
| Does sourcing's `Material` follow the BOM type? | `Component` / `Component` / `Material` | **Moot.** No Material column, so nothing to decide — and `bomType` does not have to be threaded into the document after all |
| Is `description` the right Part Details for services? | — | It is the **second** line now, under `label`. A null description just means the cell is one line |
| Fab / assembly printing `Nos` in Part Details | duplicated the UOM column | Gone — `humaniseUnitType` is no longer called for the identity column |
| Box build printing `Pcb Assembly` / `Pcb assembly` | the same field twice | Gone — the category becomes the group header, the sub-line's own label names the row |

### What is lost

Nothing a reader was using. The literal `Component` said only "this is a sourcing line", which
the document already says in its line summary (`3 Component Types`) — and said it wrongly for an
`other` BOM, where the line is a material.

The table also gets one column narrower, which `Part Details` needs: it now carries up to three
stacked values.

### `label` is the part details — it is only called `label` at quote time

For fab, assembly and box build, `label` is the one thing naming the row, and moving it into
`Part Details` is not a workaround for the column being removed. It is what the field already
holds: the quote form asks the vendor what the line is, and what they type is the part detail.
`label` is the form's name for the input, not a description of the value.

So the mapping is the same on both sides of the old branch:

| | `Part Details` line 1 | lines beneath |
|---|---|---|
| Sourcing | the MPN (or item name on an `other` BOM) | buyer part code, `MSL · RoHS` |
| Fab / assembly / box build | the cost line's `label` | its `description` |

Which means `documentLines` stops branching on `unitType` to decide the identity at all. Both
paths read one field for the name and differ only in what is stacked under it — the same
simplification change 6 makes to `uom` and `packaging`, in the same function.

Worth considering alongside: `QuoteCostLine.label` could be renamed to say what it carries. That
is a quote-side change with its own migration and blast radius, so it is noted here rather than
folded in.

---

## Change 12 — two delivery dates, on the agreement

| Column | Type | Set by | When | Prints on |
|---|---|---|---|---|
| `required_delivery_date` | `date` (mode string) | the **buyer** | before the PO is generated | PO |
| `committed_delivery_date` | `date` (mode string) | the **vendor** | before the PI is generated | PI |

Both on `po_pi_agreements`, nullable, as plain columns beside `buyerTaxId`. One additive
migration, no backfill — an agreement without them prints nothing where they would go.

**Always per agreement, never per line.** An order is delivered on a date; the lines do not each
arrive separately, and a PO carrying two hundred identical dates is two hundred chances to get
one of them wrong. If staggered delivery ever becomes real it is a new feature with its own
shape, not an override column added speculatively.

### Not snapshots

A snapshot exists because the truth lives elsewhere and can move — a billing profile the org
edits tomorrow. These two have no source elsewhere: each party types their date on this
agreement, so the column IS the truth.

### The committed date is typed, never calculated

The vendor enters it before generating the PI. Not prefilled from `leadTimeDays`, not derived
from the issue date.

A date the system computed and the vendor never looked at would print as a commitment nobody
made, on a document they sign. And it could not be done uniformly anyway — lead time exists only
for component sourcing (`bom_quote_offers.lead_time_days`, per line); fab, assembly and box build
have no lead-time field at all.

Two columns rather than one, so a PI that echoed the buyer's date back cannot be mistaken for
an acceptance of it.

---

## Change 13 — date code, shelf life and CoC, on the BOM line

These three are **component sourcing only**. Fabrication, assembly and box build get none of
them, and nothing about those three sheets changes.

| Column on `bom_line_items` | Type | Prints as |
|---|---|---|
| `date_code_max_age_months` | `integer` | `≤ 24 months` |
| `min_shelf_life_remaining_pct` | `integer` (1–100) | `≥ 80% remaining` |
| `coc_required` | `boolean not null default false` | `CoC`, only when true |

### Why the BOM line and not the agreement

They are facts about a PART, not about an order. A moisture-sensitive IC can want a tighter date
code than the passives beside it; a solder paste has a shelf life and a resistor does not; a CoC
is demanded for the parts that matter, not uniformly.

`bom_line_items` is where the buyer's other per-part statements already live —
`manufacturer_hint`, `description_hint`, `designator_hint`, `uom_id`, `packaging_id` — all
captured from their own spreadsheet at the same moment. These three join that set.

And it is the only service with a BOM, which is why the other three get nothing: there is no
row to put them on, and no part for them to describe.

### Where they are entered

The existing BOM mapping. `bom_files.updated_bom` is free-form jsonb that the client edits, and
`sourcing.repository.ts` maps each row onto a `bom_line_items` insert:

```ts
manufacturerHint: row.manufacturer?.trim() || undefined,
descriptionHint:  row.description?.trim()  || undefined,
designatorHint:   row.designator?.trim()   || undefined,
```

Three more fields alongside. No new screen, no new step — the customer states them when they map
their spreadsheet columns, before any quoting happens.

⚠️ **There are TWO ingest sites**, around `sourcing.repository.ts:228` and `:543`. Both build the
same insert. Updating one and not the other means a BOM that arrived by the other path silently
drops all three.

### How they reach the paper

Already joined. The PO's sourcing query (`findAcceptedLinesForVendor`) reads `bom_line_items`
today for exactly this kind of value:

```sql
description: coalesce(bom_line_items.description_hint,  components.description)
make:        coalesce(bom_line_items.manufacturer_hint, components.manufacturer)
```

So the chain is three selects and three fields carried:

```
bom_line_items.date_code_max_age_months
  → findAcceptedLinesForVendor select
    → PoPiCostLine
      → CostLine (the document's narrowing)
        → PoPiDocumentLine → printed
```

### What this plan removes

The earlier draft needed a stable id on every cost line, a `po_pi_line_requirements` table and a
324-line jsonb backfill — all of it to give fab, assembly and box build a per-line identity they
do not have. None of that is needed now:

| Earlier | Now |
|---|---|
| `id` inside `cost_breakdown[i]` for three services | — not needed |
| Backfill 324 lines across 247 offers | — not needed |
| `po_pi_line_requirements` override table | — not needed |
| `PoPiCostLine.id`, `PoPiDocumentLine.id` | — not needed |

Because the two per-agreement facts live on the agreement, and the three per-part facts live on
a row that already has an id: `bom_line_items`.

### Where the three print

Two columns and one stacked line, decided by how wide each value is.

| Field | Where | Prints |
|---|---|---|
| `date_code_max_age_months` | **its own column**, `Date Code` | `≤ 24mo` |
| `coc_required` | **its own column**, `CoC` | `Yes`, blank when false |
| `min_shelf_life_remaining_pct` | **line 4 of `Part Details`** | `Shelf life ≥ 80% remaining` |

The first two are a few characters wide and read as a grid — a buyer scanning for the one line
with a tighter date code wants a column, not a sentence. `≥ 80% remaining` is too long for a
narrow column and sits naturally under MSL and RoHS, which are the same kind of fact about the
same part.

### All three are PO-only

They are the buyer's requirements, so they follow MSL / RoHS and the old handling section: off
the PI entirely. A proforma invoice is the seller's paper, and it does not echo the buyer's
instructions back at them.

So the PI keeps the seven columns it has — no `IPN`, no `Date Code`, no `CoC`.

### Hidden when nothing uses them

Both columns disappear when no line on the document carries a value — which is **every**
fabrication, assembly and box build PO, since those services have no BOM line to state them on.
Same mechanism as `IPN` in change 11, and the same consequence: `lineTable`'s colspans stop
being literal.

| Document | Columns |
|---|---|
| Sourcing PO, requirements stated | Line · IPN · Part Details · Qty · UOM · Packaging · Date Code · CoC · Unit Price · Amount |
| Sourcing PO, none stated | the same minus Date Code and CoC |
| Fab / assembly / box build PO | Line · Part Details · Qty · UOM · Packaging · Unit Price · Amount |
| Any PI | as the row above |

## Terms page header

The terms page masthead has the same eyebrow-over-title shape, but its eyebrow is
`ATTACHED TO PURCHASE ORDER ACME/PO/2026/014` — not a company name. **It stays.** A loose page
has to say what it belongs to, which is the opposite of the masthead problem on page 1.

## What this costs in code

No schema change and no migration — every value is already frozen on the agreement.

| File | Change |
|---|---|
| `po-pi.document.ts` | add the tax line to `poPiBillingSnapshot`'s `lines` — it already reads the same record |
| `po-pi.document.ts` | drop `Buyer Tax ID` and `Required Documents` from `documentTerms`; delete `PO_PI_DOCUMENT_COPY.requiredDocuments` |
| `po-pi.document.html.ts` | masthead: the left `.eyebrow` prints `projectName` instead of `buyerName`, and is omitted when there is no project |
| `po-pi.document.html.ts` | `.meta`: one stacked block → a two-column row, buyer left, seller right, project gone |
| `po-pi.document.html.ts` | a little CSS — the meta becomes a flex row with the same `justify-content: space-between` the masthead already uses |
| `po-pi.document.html.ts` | the `Supplier Packaging` heading becomes `Packaging` |
| `PO_PI_DOCUMENT_TEMPLATE_VERSION` | **bump to 3**, so an agreement in flight picks up the new sheet and an accepted one keeps the paper that was agreed |

`buyerName`, `supplierName` and `projectName` all stay on the type; only where they print
changes. `projectName` is already nullable, so the eyebrow simply has nothing to print on a
document raised without a project — the title then sits where it does today.

The Seller party block already calls `poPiBillingSnapshot`, so it inherits the tax line from the
same one-line change.

---

## Build order

Thirteen changes, but they are not thirteen pieces of work. Grouped by what has to exist before
the next thing can use it.

| Phase | State |
|---|---|
| 1 — schema | ✅ done, migration generated and held |
| 2 — carry the data in | ✅ done |
| 3 — the document builder | ☐ next |
| 4 — the renderer | ☐ |
| 5 — frontend | ☐ |
| 6 — verify | ☐ |

### Phase 1 — schema ✅ DONE

Branch `feat/po-pi-document`, off `feat/oms`. Renamed from `docs/po-pi-layout` once it started
carrying a migration.

| | Change | File |
|---|---|---|
| ✅ | `po_pi_agreements`: `required_delivery_date`, `committed_delivery_date` — both `date` (mode string), nullable | `db/schema/po-pi.ts`, `date` added to its pg-core imports |
| ✅ | `bom_line_items`: `date_code_max_age_months`, `min_shelf_life_remaining_pct` — `integer`; `coc_required` — `boolean not null default false` | `db/schema/quotes.ts`, `boolean` added to its imports |
| ✅ | Generated, **not applied** | `migrations/0200_add-po-delivery-dates-and-bom-requirements.sql` |
| ✅ | `npm run typecheck` | clean |

```sql
ALTER TABLE "po_pi_agreements" ADD COLUMN "required_delivery_date" date;
ALTER TABLE "po_pi_agreements" ADD COLUMN "committed_delivery_date" date;
ALTER TABLE "bom_line_items" ADD COLUMN "date_code_max_age_months" integer;
ALTER TABLE "bom_line_items" ADD COLUMN "min_shelf_life_remaining_pct" integer;
ALTER TABLE "bom_line_items" ADD COLUMN "coc_required" boolean DEFAULT false NOT NULL;
```

Five `ADD COLUMN`s, nothing destructive. Nothing is backfilled: every column is nullable or
defaulted, so existing agreements and BOM lines print exactly what they print today.
`db:status` reported the journal already leading the database, so it applies normally at merge
— see Runbooks §B in docs/44 for the apply rules.

**Two decisions made while writing it**

| | |
|---|---|
| `coc_required` is `not null default false`, the two integers nullable | "Not required" is the ordinary state, so a tri-state there would make every reader handle a null that means the same as false. The integers ARE tri-state — null means the buyer stated no limit, which is not a limit of zero |
| `date`, not `timestamp` | A delivery is agreed on a calendar day. A timestamp carries a time nobody stated and a zone that can move the day across a border |

### Phase 2 — carry the new data in ✅ DONE

| | Change | File |
|---|---|---|
| ✅ | The three fields at the boundary | `bom.schema.ts` — `dateCodeMaxAgeMonths` (int, ≤ 600), `minShelfLifeRemainingPct` (int, 1–100), `cocRequired` (bool). All optional |
| ✅ | BOM ingest writes them | `sourcing.repository.ts` — **one** site now, see below |
| ✅ | A copied project carries them | `project-copy.repository.ts` |
| ✅ | The accepted-lines query selects them | `sourcing.quote.repository.ts` → `findAcceptedLinesForVendor` |
| ✅ | `PoPiCostLine` carries them | `po-pi.schema.ts`; `SERVICE_LINE_DEFAULTS` nulls the two counts and sets `cocRequired` false |
| ✅ | PO issue accepts `requiredDeliveryDate` | `po-pi.schema.ts` → `.service.ts` → `.repository.ts` → `.dto.ts` |
| ✅ | PI issue accepts `committedDeliveryDate` | same four |
| ✅ | Both published on the agreement response | `poPiAgreementSchema`, `toPoPiAgreement` |
| ✅ | `npm run typecheck` | clean |

Verified on the built OpenAPI document:

| Component | Carries |
|---|---|
| `IssuePo` | `requiredDeliveryDate` |
| `IssuePi` | `committedDeliveryDate` |
| `PoPiAgreement` | both |
| `PoPiCostLine` | `dateCodeMaxAgeMonths`, `minShelfLifeRemainingPct`, `cocRequired` |
| `PATCH …/bom-files/{id}` | all three on each `updatedBom` row |

#### The two-ingest-site trap is gone, not documented

`createWithBoms` and the attach-BOM path each held an identical copy of the same thirteen-key
mapping. They were extracted into **`bomLineRowsFrom`**, which takes the only two things that
genuinely differ — how each resolves the BOM type, and the enrichment status a line starts in.
Adding a column is now one edit instead of two that look alike.

`project-copy.repository.ts` is deliberately NOT folded in: it maps row-to-row rather than
parse-to-row, and which fields travel to a copy is a decision per field. It carries the three
because the vendor prices the COPY — a supplier quoting blind to "this needs a certificate"
returns a price against conditions they never saw.

#### ⚠️ A bug the typecheck could not catch

Adding the two dates to the repository's INPUT types compiled clean while the repository was
still not writing them: `issuePo`'s insert and `issuePi`'s update list their columns explicitly,
so an unused input field is silently legal. The API would have accepted a date, returned 200 and
stored nothing.

Found by reading the insert rather than trusting the green typecheck. `requiredDeliveryDate`
went into the shared `buyer` object, which is spread at **both** call sites — the first insert
and the re-issue update — so a re-raised PO picks up a corrected date, matching how the party
snapshots already behave.

#### Decisions

| | |
|---|---|
| `z.string().date()` for both dates | The house pattern already in `orders.schema.ts:516` (`docDate`), on zod 4.4.3 |
| Both optional at the boundary | A PO is a valid commitment without a date; requiring one would have the buyer invent it. The service converts `undefined → null`, so the column always states something |
| Numbers, not free text, for date code and shelf life | `≤ 24 Months` as a string cannot be compared against `grn_lines.date_code` later |
| `cocRequired` is `z.boolean()` on the cost line, not nullable | The question is binary. The two counts ARE tri-state — null means no limit stated, not a limit of zero |

### Phase 3 — the document builder (`po-pi.document.ts`)

Pure, no I/O — this is the phase worth being careful in and the easiest to check.

| | Change | Note |
|---|---|---|
| ✅ | Widen the `CostLine` narrowing | It dropped ten of the eighteen fields the resolver sends. Now carries `uom`, `make`, `description`, and the three requirements |
| ✅ | **6** — read `uom` and `packaging` on every line | The `unitType === 'component'` branch is gone. `componentUom` / `serviceUom` collapsed into one `fallbackUom`, reached only by a row written before the catalogue existed |
| ✅ | **9** — drop `material` from `PoPiDocumentLine` | `label` becomes `partNumber` for services too; `humaniseUnitType` no longer called for identity |
| ✅ | **10** — carry `make` and `description` onto the line | Both already flowed from `coalesce(bom_line_items.manufacturer_hint, components.manufacturer)`; only the document's narrowing dropped them |
| ✅ | **13** — carry the three requirements; null on non-sourcing | Via `asOptionalNumber`, so an unstated limit stays absent rather than becoming `≤ 0 months` |
| ✅ | **8** — MSL / RoHS move onto the line; delete `componentHandling` | Three-state rule kept: level · `Not Applicable` · write-in rule for null |
| ✅ | **7** — box build flattens to sub-lines, each carrying its cost group | `po-pi.quote-source.ts`. Verified against live data: 11 lines sum to the offer subtotal exactly |
| ✅ | **1** — `poPiBillingSnapshot` appends the tax line | One line; the Seller block inherited it free, so the PI gained a seller tax id it never printed before |
| ✅ | **2, 12** — `documentTerms`: drop `Buyer Tax ID` and `Required Documents`, add the two delivery dates | |
| ✅ | Delete `PO_PI_DOCUMENT_COPY.requiredDocuments` and `.componentMaterial` | |
| ✅ | **Quantity summary groups per unit** | Not in the original thirteen. Summing mixed units gave one meaningless number; it now reads `1,700 pcs · 150 (no unit)` |

### Phase 4 — the renderer (`po-pi.document.html.ts`)

| | Change |
|---|---|
| ✅ | **3, 4** — masthead: eyebrow prints `projectName`, not `buyerName` |
| ✅ | **4** — `.meta` becomes a two-column row, buyer left, seller right |
| ✅ | **9, 11** — table: `Material` out, `IPN` in between `Line` and `Part Details` |
| ✅ | **5** — `Supplier Packaging` → `Packaging` |
| ✅ | **13** — `Date Code` and `CoC` columns, each appearing only when a line has something to put in it (`columnsFor`) |
| ✅ | **8, 10, 13** — the four-line `Part Details` stack |
| ✅ | **8** — delete `handlingSection` |
| ✅ | **Computed colspans** — `identitySpan` / `labelSpan` / `tableWidth`, derived once from `columnsFor` |
| ✅ | Group headings above box build's sub-lines | Not in the original thirteen; it falls out of change 7 |
| ✅ | Bump `PO_PI_DOCUMENT_TEMPLATE_VERSION` to **3** |

### Phase 4b — retiring `unitType` (not in the original thirteen)

Came out of reviewing change 7's output: the box build rows carried a `category` field, and
`category` turned out to be the wrong word twice over — box build's own schema already uses it
for `line_kind`, and component sourcing uses it for a line's part class (`Connector`). Pulling
that thread found `unitType`, which was dead weight holding one live job.

**What `unitType` was.** The vendor's free-text unit box from before the UOM catalogue —
`'board'`, `'lot'`, typed by hand with nothing validating it. `uom` replaced it as the real unit
and both quote schemas say so (*"Replaces the old free-text `unitType`"*), but it was never
deleted, because by then two readers had started testing `=== 'component'` on it as a cheap way
to ask which service raised the document. A dead unit field had become a live discriminator by
accident, holding three different meanings at once.

**Why the discriminator could not simply move to another field.** Nothing about a row
distinguishes a bought part from work performed: an `other` BOM line has no make, no MSL and no
part code, exactly like a service line. It is a fact about the DOCUMENT, not the row — every row
on one PO shares it — so it belongs where `projectName` already sits.

| | Change | Note |
|---|---|---|
| ✅ | `unitType` deleted from `poPiCostLineSchema` and all four writers | Nothing stored had to move: it exists in no table, and `cost_breakdown` is not persisted either — `po_pi_agreements` has six jsonb columns and the lines are rebuilt from the quote on every fetch |
| ✅ | `category` → `costGroup`, carrying the **raw** `line_kind` | Was publishing the display string `Pcb Assembly`; a reader cannot group, filter or translate against English. Both renderers title-case it themselves |
| ✅ | `projectType` onto `PoPiDocumentContext` | The service already had it as the resolver key, so no new query |
| ✅ | `projectType` onto the agreement LIST response | `getForCustomer` already resolved `kind` for its gate. One field, no extra read |
| ✅ | Frontend: the client keeps the envelope | It was unwrapping `.agreements`, so the hook, its options type and three panels had to change to carry the kind down |
| ✅ | Frontend: box build gets group headings on screen too | Previously only the printed sheet grouped them |
| ✅ | `PoPiViewProjectType` = both portals' unions | The vendor's `type` is `RfqProjectType`, which carries `mechanical_sourcing` — a value the backend's four-member `PROJECT_TYPES` does not have. A union rather than one side casting into the other's |

No template version bump: 3 is still unreleased, and its note already covers the cost group.

#### The knock-on: what the sheet CALLS its lines

Retiring `unitType` surfaced a second bug of the same family. `isComponents` was true for every
sourcing project, so a mechanical or `other` BOM printed **"56 Component Types"** over lines that
are not components — the identical error the deleted `componentMaterial: 'Component'` constant
made on each row, one level up. It is live on **12 agreements today** (8 `other`, 4 mechanical,
all at `pi_issued` or `pi_accepted`).

`projectType` alone cannot fix it: all three BOM kinds are `component_sourcing`. The BOM kind has
to come too, and it rides on the read that was already fetching the project's name — the sourcing
table is joined there for the name, so it is one more select key, not another query.

| Case | Noun |
|---|---|
| sourcing · electrical | `923 Component Types` |
| sourcing · mechanical | `12 Parts` |
| sourcing · `other` | `56 Items` |
| sourcing · BOM kind unknown | `5 Items` — the weakest of the three claims, never `Component Type` |
| fabrication / assembly / box build | `N Lines` |

| | Change | Note |
|---|---|---|
| ✅ | `findProjectName` → `findProjectHeader`, returning `{ name, bomType }` | `projects.type` deliberately not returned: both callers hold it from the gate, non-null and already checked against the resolver registry |
| ✅ | `poPiLineNoun(projectType, bomType)` — exported from `po-pi.document.ts` | One rule, so the sheet and the screen cannot disagree about what they are listing |
| ✅ | `bomType` on `PoPiDocumentContext` and on the agreement LIST response | |
| ✅ | Frontend mirrors the four nouns; column header reads `Component` / `Part` / `Item` / `Line` | |
| ✅ | Monospace only where the label is a real part number | An `other` BOM's label is prose somebody typed; it no longer gets a code face |

Existing mechanical and `other` papers re-render with the corrected noun at merge, which is the
intended outcome — they are wrong today.

**Parked — the four zero-amount box build rows.** Reproduced on *Dual-Band Industrial Gateway*
(`847cdb0a-30a4-49c2-84cd-5cd6b9328be1`, Elecbits XOR ← Elecbits, `pi_accepted`): 4 of its 8
groups have no breakdown, and all four are ₹0.00 with notes reading *"Your team packs and
ships…"* — scopes the CUSTOMER handles, which is why nothing was broken down. The fallback row's
comment claims its total *"is still owed, and dropping it would make the printed lines stop
adding up"*, which the data disproves: the 11 published lines sum to the subtotal exactly, and
the four zeroes contribute nothing. The row is still worth printing, for a different reason — it
records the scope split — but the comment is wrong and the question of whether a ₹0.00 line with
`-` for its unit belongs on the sheet is open. **Left as is deliberately; revisit before merge.**

### Phase 5 — frontend

The frontend no longer draws the sheet — `PoPiDocumentButton` downloads the backend PDF — so
this is forms, not layout.

| | Change | Where |
|---|---|---|
| ✅ | BOM mapping gains the three per-line fields | Mappable AND editable. `BOM_FIELDS` + `EMPTY_MAPPING` for auto-detect, `BomDraftLine` + the three row mappers, and a "Buyer requirements" group in `LineEditorPanel`. The two counts stay strings while editing (a half-typed number is a valid editing state); `cocRequired` is a real boolean, so `onEdit` widened to `string \| boolean` — a draft row holds the boolean, a source cell gets `Yes`/blank |
| ✅ | PO issue dialog gains `requiredDeliveryDate` | `IssuePoDialog.component.tsx`, on the TERMS step — it is a condition the vendor answers, and the addresses step was already two card lists. Optional; `min` today plus a submit-time check, since `min` is advisory. Five layers: copy, dialog, props, `IssuePoVariables`, `useIssuePo` — the mutation names each key because the schema is `.strict()`, so a spread would have dropped it silently |
| ✅ | PI issue gains `committedDeliveryDate` | `Vendor/Po/PoPiPanel.component.tsx`, on its TERMS step, mirroring the PO's. Optional, same `min`-plus-submit-check. Three layers only — the vendor mutation passes its payload straight through, where the customer's names each key |
| ✅ | On-screen agreement view — decide whether it shows the new fields | Done in 4b, because retiring `unitType` forced the frontend open anyway. It now takes `projectType` and groups box build's rows; the three requirement fields are NOT shown yet — additive, so safe to add later |

**Phase 5 is complete.** All three fields and both dates can now be entered, so changes 12 and
13 can be seen end to end for the first time.

Three decisions worth keeping:

- **Auto-detect matches on narrow phrases only** (`date code max`, not a bare `date`). A wrong
  match here writes a purchasing condition nobody asked for onto every line of the BOM.
- **A mistyped cell is dropped, not sent.** The server's bounds — months 1-600, percent 1-100 —
  are mirrored in the editor, and `toBomLine` omits anything that fails them. Otherwise one bad
  cell would 400 the whole BOM. The editor shows the error beside the field while it is typed.
- **`cocRequired` is sent only when true**, and an unrecognised cell reads as false rather than
  a guess. A certificate is a real cost; inferring one from an ambiguous cell asks the vendor to
  price something nobody requested.

Verified by round-trip: a saved line through `savedDraftRows` → `toBomLine` returns the same
values, and absent stays absent rather than becoming zero.

### Phase 6 — verify

| | Check | Result |
|---|---|---|
| ✅ | `npm run typecheck` | Clean in BOTH repos — the frontend is in scope now (see 4b) |
| ✅ | A box build PO — sub-lines grouped by cost group, totals unchanged | Rendered from the shared RDS: 11 lines summing to ₹11,35,095.00 against an offer subtotal of ₹11,35,095. Headings `Pcb Assembly`, `Testing Validation` emitted from the raw kinds |
| ✅ | Line summary and quantity summary | `3 Lines` / `20 nos · 10 hr` on box build; `1 Component Type` / `10 pcs` on sourcing |
| ☐ | Generate a PO for each of the four services against the local database | Now possible: `.env.local` is in place and `npm run db:refresh-local -- --apply` gives a local copy of the shared data with 0200 applied (226 migrations, all five columns verified) |
| ☐ | A sourcing PO with no requirements set — `Date Code` / `CoC` columns absent, not blank | Blocked on Phase 5: nothing can set them yet |
| ☐ | A fab PO — no `IPN`, no requirement columns, and `uom` / `packaging` now printing where change 6 fixed them | |
| ☐ | A PI — no IPN, no requirements, Seller block with its tax id | |
| ☐ | An agreement with no quote — still prints the "no lines" sentence | |
| ☐ | Apply the migration (runbook §B) only at merge | 0200, generated and held. **Applied to the LOCAL database only** — the shared RDS is at 225 migrations with none of the five columns |

**Deploy ordering is not optional for this one.** The schema declares the two agreement dates, so
Drizzle puts them in the `SELECT` for every `po_pi_agreements` read. Ship the code before the
migration and every PO/PI read fails — `column po_pi_agreements.required_delivery_date does not
exist` — platform-wide, old agreements and new alike. Observed during development, by pointing a
server started before `.env.local` existed at the shared database.

### What is NOT in this plan

| | Why |
|---|---|
| Cost-line `id`s in the jsonb | Dropped — nothing is per-line on the three services any more |
| `po_pi_line_requirements` table | Dropped — same reason |
| The 324-line jsonb backfill | Dropped |
| Issue date on the sheet | `po_issued_at` / `pi_issued_at` exist and are never read. A one-line addition, but not asked for |
| Signature block, `Total (INR)`, GST rate | Still open below |

---

## Review findings — raised, not yet fixed

A `/code-review high` pass over the working tree of both repos on 2026-10-30 raised eight items.
**All eight were verified against the code before being written down here, and none is fixed.**
All eight were introduced by this plan's own work, so none is inherited.

What the review could NOT fault, for the record: both repos typecheck; migration 0200 is
consistent (`0200_snapshot.prevId` chains to `0199.id`, journal `when` strictly increasing, both
tables' columns present); the new colspan arithmetic sums correctly for all eight combinations of
the three optional columns; and box build's sub-line amounts reconcile against
`totalQuotedAmount`, which `boxbuild.quotes.pricing.ts` defines as `Σ quantity × quotedUnitPrice`.

### Fix before merge — ALL THREE FIXED 2026-10-31

| # | Fixed by |
|---|---|
| 1 | `bomType` threaded through the vendor panel, reusing the guard `RfqProject.page.tsx` already applies for the quote table. `/vendor/po/:id` deliberately still passes null — it renders only when the RFQ read was refused, so the kind is genuinely unknown and `'Line'` is the honest answer |
| 2 | The bare `'date code'` and `'shelf life'` needles removed. Bare `'coc'` kept, with a comment recording the substring risk that was measured rather than assumed |
| 3 | `assertSameServer()` compares `pg_control_system().system_identifier` read through `DATABASE_URL` and through `docker exec`, and refuses unless identical. Proven against a second throwaway Postgres on loopback with identical credentials: refused naming both ids, and `xor_dev` was intact afterwards (135 tables, 226 migrations) |


| # | Where | What |
|---|---|---|
| 1 | `Vendor/Po/PoPiPanel.component.tsx:354` (FE) | **Three spellings of one noun.** The panel passes `projectType` but never `bomType`, so `poPiLineNoun('component_sourcing', null)` falls to `'Item'`. One sourcing agreement reads **Component** on the customer screen, **Item** on the vendor's, **Component Type** on the PDF both download, and **Line** on `/vendor/po/:id` (which passes `type={null}`). MPNs also lose their monospace face in the vendor's view. This is precisely the screen-vs-paper disagreement the shared helper exists to prevent |
| 2 | `constants/Customer/bom/mapping.constants.ts:60,66` (FE) | **Auto-detect can invent a purchasing condition.** The needle lists end in the bare phrases `'date code'` and `'shelf life'`, which are standard BOM columns meaning the part's ACTUAL date code and its OWN shelf life. A sheet with a `Date Code` column auto-maps to "Max date code age (months)"; a cell reading `24` passes the 1-600 bound and is printed on the PO as a buyer requirement, on every line. The block comment claiming these are "narrow phrases on purpose" is wrong about exactly these two. Fix: drop the two bare variants, keep `date code max` / `max date code` / `date code age` and `shelf life remaining` / `min shelf life` |
| 3 | `scripts/refresh-local-db.ts:97` (BE) | **The guard does not guard what the README promises.** It checks `target.hostname` from `DATABASE_URL`, but the destructive statements never use `target` — they run `docker exec <CONTAINER> psql`. A `DATABASE_URL` pointing at a host-installed postgres on 5432 passes the guard, the script drops the CONTAINER's `xor_dev`, then verifies and migrates the untouched host database: a refresh that reports success while refreshing a database nobody uses. A loopback SSH tunnel to the shared RDS satisfies it too. The port is not checked. The README text ("It will not touch anything but a local database… there is no override flag") claims more than the code delivers — fix the code or soften the README, not neither |

### Fix when convenient — ALL FIVE FIXED 2026-10-31

| # | Fixed by |
|---|---|
| 4 | `PoPiDeliveryDates` renders both dates between the timeline and the parties — above the accept/reject buttons, where the vendor needs them. Required the dates on `PoPiAgreement` AND on `PoPiDocumentSource`, neither of which carried them, which is why nothing could read them back |
| 5 | One `formatDate` for every date on the sheet, printing `15-08-2026`. All three are `date` columns, so a date-only string is reformatted by SPLITTING it — parsing gives UTC midnight, which renders as the previous day anywhere west of UTC. The frontend's new `formatIsoDate` follows the same rule so screen and paper agree |
| 6 | `orderBy(offerId, lineKind)` on `listLinesByOfferIds`. `line_kind` is a pgEnum, so this sorts by DECLARED order, not alphabetically — procurement → fabrication → assembly → programming → enclosure → product assembly → test → packaging, which is the manufacturing sequence. Verified stable across repeated reads |
| 7 | `committedDeliveryDate: null` added to the reset list. The rule either way: an identity survives a re-issue, a statement does not |
| 8 | `PoPiDocumentHandling` and `PO_PI_DOCUMENT_COPY.handlingTitle` deleted |


| # | Where | What |
|---|---|---|
| 4 | `Common/PoPi/PoPiAgreementView.component.tsx` (FE) | **Neither delivery date is ever read back.** Both are written and both ride on `poPiAgreementSchema`, but grep finds only setters. The vendor accepts a PO from a screen showing no delivery requirement at all, and the buyer's own hint says "the vendor states its own committed date" — which the vendor can only discover by downloading the PDF |
| 5 | `po-pi.document.ts:575,585` (BE) | **Two date formats on one sheet.** The two delivery lines interpolate the raw `YYYY-MM-DD` column value while the terms block uses the module's own `formatDate` (pinned `en-IN`, `Asia/Kolkata`). A PO reads `Effective 24 Jul 2026` in one block and `Required Delivery 2026-08-15` in another |
| 6 | `boxbuild.quotes.repository.ts:542` (BE) | **Box build group order is not guaranteed.** `listLinesByOfferIds` has no `orderBy`, so the comment added in change 7 — "the lines arrive in group order, so comparing against the previous row is enough" — is incidental, not true. Sub-lines stay contiguous (one row's JSON) so headings never duplicate, but GROUP order can shift between renders; because line order feeds `hashDocumentModel`, it also causes spurious regeneration of stored PDFs. An `orderBy` on `line_kind` makes the claim real |
| 7 | `po-pi.repository.ts:401` (BE) | **`issuePo`'s reset misses `committedDeliveryDate`.** The "reset the prior attempt" block nulls every other seller-side field. Re-issuing a PO over a `pi_rejected` row carries the vendor's stale committed date, which the schema hands to both portals. Self-corrects at the next PI issue and is invisible on screen today, so the window is bounded — but it belongs in that list |
| 8 | `po-pi.document.ts:45,250` (BE) | **Dead code.** `PoPiDocumentHandling` and `PO_PI_DOCUMENT_COPY.handlingTitle` lost their only referent when `handlingSection` was deleted in change 8. `noUnusedLocals` does not catch them because both are exported. CLAUDE.md §8 asks for dead code to be removed |

---

## After the first merge — further changes (PR #102 follow-up)

Shipped on `fix/po-pi-document-tweaks`, once the redesign was in front of real documents.

| Change | Why |
|---|---|
| **`HSN / SAC` column**, before Unit Price, on BOTH papers | `taxCode` was already frozen on the offer and already published on the cost line — the document never read it. An invoice is where a rate is justified: a reader checking GST must see which heading each line was taxed under, and a BOM legitimately spans several. Not masked on the PI, unlike IPN and MSL, because the PI is the paper that needs it most. Live on 5,510 of 6,339 sourcing offers |
| **Total in words**, under the figures | The line every invoice carries. On the MODEL, not the renderer, so it is covered by the document hash — a renderer that computed it could let the words and the figure drift apart across a re-render |
| **Column widths rebalanced** | MSL was the widest text column because its cell was set never to wrap, so one row reading `MSL Not Applicable` fixed the width for all of them — while IPN was squeezed hard enough to break a 15-character part code over four lines. Width was going to columns carrying no information and away from the two that identify the part |
| `Required Delivery` → **`Required Delivery Date`**, same for Committed | |

**`to-words` added as a dependency** for the spelled-out total (CLAUDE.md §9 wants the reason on
record). The hard part is not the words: INR and USD group differently — `12,34,567` is Twelve
Lakh where `1,234,567` is One Million — and both are live here, so neither can be the only one.
The package carries both plus the rounding case that catches hand-rolled spellers out, where
`999.999` must read One Thousand rather than Nine Hundred Ninety Nine and a Hundred Cents. It
replaced about seventy lines. No default locale is configured: an unknown currency code spells
the bare number with its code in front, because defaulting to `en-US` would print "Dollars" on a
document denominated in something else — a misstatement of what is payable, not a formatting slip.

Colspans were re-verified across **256 column combinations** after the new column; three footer
rows span them, and one miscount slides the totals out from under their own headings.

## Still open

| Question | Note |
|---|---|
| **Issue date is stored but never printed** | `po_pi_agreements.po_issued_at` and `pi_issued_at` already exist and are populated — `po-pi.document.ts` reads them **zero times**. So this is a printing gap, not a schema one, and more glaring now that change 12 puts two other dates beside them |
| **Signature / acceptance block** | Status is a printed sentence; there is nowhere to sign |
| **GST carries no rate** | Deliberate — fab's is on the offer, sourcing's is per line, a BOM spans headings — but a reader cannot check the arithmetic from the paper |
| **`Total` does not name the currency** | Only the `₹` glyph says it. The reference prints `Total (INR)` |
| **Conditional columns recompute colspans** | `IPN` (change 11) and `Packaging` are hidden when no line has a value; `lineTable`'s colspans are literal today |

### Settled

| | Decision |
|---|---|
| Tax id label inside the party block | **Bare** — the block heading says whose it is and `poPiTaxLine` already prefixes the type |
| `BUYER` / `SELLER` headings on the meta row | **Keep** — two bare names leave no way to tell which side is which, and they match `BILL TO` / `SHIP TO` below |
| MSL when absent | **Three states**, not two — see the Part Details stack above |
| Where the delivery dates live | **The agreement**, always per agreement — change 12 |
| Where date code / shelf life / CoC live | **`bom_line_items`**, per line, sourcing only — change 13 |
| Per-line override table + cost-line ids | **Dropped** — change 13 makes both unnecessary |
| Fab / assembly packaging | **Print it** — change 6 |
| `Material` column | **Removed** — change 9 |

---

## Notes for the redesign

Observations from reading the current sheet, not decisions:

- **The masthead prints the buyer's name on both papers.** On a PI — which the seller raises —
  the eyebrow above `PROFORMA INVOICE` is still the buyer. The seller's identity appears only in
  the third party column, lower down.
- **`Supplier:` and `Buyer:` are restated in `.meta`** directly above party blocks that carry the
  same two organisations in full.
- **`Required Documents: Invoice , Delivery Challan`** is a hardcoded constant with a stray space
  before the comma.
- **No issue date anywhere on the sheet.** The reference carries a year; the terms page carries
  the T&C effective date. Neither is the date the PO was raised.
- **No signature or acceptance block.** Status is a printed sentence in the terms block.
- **`GST` carries no rate**, for the reason given above — a reader cannot check the arithmetic
  from the paper alone.
- **Nothing states the currency** beyond the `₹` glyph on each amount.
