# 30 — Inward flow: purchase order → gate entry → GRN → IQC → inventory

**Status:** plan, not implemented. No code written. For review before any schema work.
**Scope:** the inbound half of the material lifecycle — the buying org raises a PO on a
registered vendor, the shipment arrives at the gate, is verified line by line, a GRN is cut,
IQC inspects it, and only conforming material becomes stock.
**Source of truth for the quality rules:** the factory quality pack, `Eb-5_Quality`:

| Ref                 | Document                                          | What this plan takes from it                       |
| ------------------- | ------------------------------------------------- | -------------------------------------------------- |
| EB//QA/PRO/IQC/001  | IQC Inspection Procedure                          | the 9-step receiving→release procedure, quarantine |
| EB/QA/PRO/SP/002    | IQC Sampling Plan (ANSI/ASQ Z1.4, Level II)       | sample sizes, AQL by material type, Ac/Re          |
| EB/QA/FRM/IIC/001   | Incoming Inspection Checklist                     | the generic 9-item checklist + disposition block   |
| EB/QA/FRM/CIIR/003  | Component Incoming Inspection Report              | the component-specific 10-item checklist           |
| EB/QA/FRM/COC/006   | Material CoC Log                                  | CoC is mandatory before release to store           |
| EB/QA/FRM/MDL/005   | Material Disposition Log                          | the four dispositions + justification + closure    |
| EB/QA/PRO/RTV/012   | Rejected Material Handling & RTV Procedure        | RTV request fields (phase 2)                       |
| —                   | NCR Procedure (Eb-5.7)                            | NCR as the formal quality object                   |

---

## 1. Where the system stands

| #   | Capability                                | Tables                                                     | State       |
| --- | ----------------------------------------- | ---------------------------------------------------------- | ----------- |
| 1   | Global MPN catalog                        | `components`                                               | built       |
| 2   | An org's own stock and its price forms    | `inventory_items`, `inventory_item_packagings`              | built       |
| 3   | Stock movement audit trail                | `inventory_item_events`                                    | built       |
| 4   | Org-to-org relationships (vendor is real) | `relationships`                                            | built       |
| 5   | File upload + per-project sharing         | `documents`, `document_shares`                              | built       |
| 6   | Gap-free document numbering               | `number_sequences`                                          | built       |
| 7   | Outbound dispatch to a customer           | `shipments`, `shipment_items`, `shipment_events`             | built       |
| 8   | **Inbound purchase order**                | —                                                           | **nothing** |
| 9   | **Expected receipt / gate entry**         | —                                                           | **nothing** |
| 10  | **GRN**                                   | —                                                           | **nothing** |
| 11  | **IQC inspection + sampling**             | —                                                           | **nothing** |
| 12  | **Discrepancy / NCR + disposition**       | —                                                           | **nothing** |

### 1.1 Three facts that shape this plan

- **`po_pi_agreements` is not a purchase order.** It is the project-and-quote-scoped
  commercial handshake that unlocks checkout: keyed `(project_id, vendor_org_id)`, with no
  lines of its own because "the project already knows its accepted offer … so the PO/PI is
  rendered LIVE from that" (`src/db/schema/po-pi.ts`). An inbound PO has its own typed lines,
  its own delivery schedule, and no project behind it. It is a **new** entity. Reusing that
  table would mean giving it lines, and then it stops being kind-agnostic — the exact property
  its comment defends.
- **`shipments` is outbound only.** It models "vendor dispatches to customer", release rules
  and AWB tracking (`docs/28`). Inward is the mirror image seen from the receiving dock, with a
  completely different state machine (quarantine, inspection, disposition). Separate tables.
- **`inventory_items.internal_part_number` is server-generated for exactly this flow.** Its
  comment already anticipates us: "that is what lets stock arrive automatically from a vendor
  dispatch — an arriving part nobody has listed still gets a number, where a required
  user-entered field would fail the delivery." So the terminal step of this plan — post
  accepted material to stock — needs no schema change to `inventory_items`; it needs an
  upsert plus an `inventory_item_events` row.

---

## 2. Decisions locked

| #   | Decision                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Every vendor is registered on the portal.** The PO is a two-sided in-app handshake; no off-platform supplier records, no manual-PO branch. |
| D2  | **One GRN per receipt, with one line per MPN+lot.** Not one GRN document per MPN — see §6.1.                                            |
| D3  | **Discrepancy and NCR are one table with a `kind` discriminator**, not two subsystems. See §7.                                          |
| D4  | **IQC v1 records the inspector's numbers; v2 computes them.** The columns are identical, so turning the sampling engine on is not a migration. See §8. |
| D5  | **Stock enters inventory only when the GRN line has passed IQC and has no open quality event.** One gate, one place in the service.      |
| D6  | **QM is a permission, not a new role system**, and the raiser of a quality event may not disposition it. See §9.                        |

---

## 3. Target flow, end to end

```mermaid
flowchart TD
    A["Buyer raises PO on a registered vendor<br/>purchase_orders + purchase_order_lines"] --> B{"Vendor responds"}
    B -->|reject| B1["po_rejected — terminal"]
    B -->|accept| C["PO accepted<br/>→ expected receipt created automatically<br/>inwards + inward_lines"]
    C --> D["Shipment physically arrives at the gate"]
    D --> E["Gate searches by PO number<br/>matches supplier PO copy + DC against the expected inward"]
    E -->|no match| E1["Gate refuses / holds at gate<br/>discrepancy: doc_missing"]
    E -->|match| F["status: in_progress<br/>material moved to IQC QUARANTINE — not store stock"]
    F --> G["Document verification<br/>DC · PO copy · invoice · CoC · RoHS · packing slip<br/>uploaded via documents"]
    G --> H["Per-line material verification<br/>manufacturer · physical condition · lot info<br/>+ shelf life when applicable"]
    H --> I["Quantity verification<br/>received vs ordered, per line"]
    G -.->|gap| X["Discrepancy note → QM"]
    H -.->|mismatch| X
    I -.->|short / excess / damaged| X
    X --> X1{"QM disposition"}
    X1 -->|accept_as_is / sort_rework| J
    X1 -->|return_to_vendor / scrap| Z["Line closed, never stocked<br/>RTV request — phase 2"]
    I --> J["GRN cut<br/>grns + grn_lines (one per MPN+lot)"]
    J --> K["IQC inspector picks up each GRN line<br/>sample size + AQL per material category"]
    K --> L{"Defects vs Ac/Re"}
    L -->|within Ac| M["accept"]
    L -->|beyond Re| N["reject → NCR raised → QM"]
    L -->|borderline| N
    N --> N1{"QM disposition"}
    N1 -->|accept_as_is / sort_rework| M
    N1 -->|return_to_vendor / scrap| Z
    M --> O["Post to stock<br/>inventory_items upsert + packaging qty += accepted_qty<br/>+ inventory_item_events row citing the grn_line"]
```

Traceability runs the whole chain backwards from a bin:

```
inventory_item_event → grn_line → inward_line → purchase_order_line → vendor + supplier lot/date code
```

---

## 4. Stage 1 — the inbound purchase order

Buyer-side document, vendor-visible. Statuses:
`draft → issued → accepted → closed`, with `rejected` and `cancelled` terminal.

**Header** — vendor org, buyer org, PO number (from `number_sequences`, prefix `PO/2026-27/`),
currency, expected delivery date, ship-to address, payment terms, optional PO PDF, notes.
**Line** — MPN (+ optional `component_id`, + `mpn_key` denormalized so an uncatalogued part
still identifies itself, same rule as `inventory_items`), manufacturer, ordered qty, UoM,
packaging, unit price, line expected date, material category.

`material_category` on the line is load-bearing: it selects the IQC checklist template and the
AQL row later. Values from the sampling plan — `bare_pcb`, `active_component`,
`passive_component`, `connector_mechanical`, `solder_paste_flux`, `msd`, `consumable`.

**On `accepted`, in the same transaction:** create the `inwards` row (status `expected`) and one
`inward_line` per PO line, carrying ordered qty forward. Buyer and vendor both see it; the gate
now has something to search for. Partial deliveries are supported because an inward's expected
qty is per line and multiple inwards can point at one PO (`ordered_qty` vs
`sum(received_qty)` closes the PO).

---

## 5. Stages 2–4 — gate entry, documents, verification

### 5.1 Gate entry

Search by PO number (also vendor name, DC number, invoice number). The dashboard returns the
expected inward with vendor, PO, expected date, and expected lines. The gate person compares it
against the supplier's PO copy and DC on the carton. On match, they record DC number, DC date,
invoice number, vehicle/LR number, carton count, and transition `expected → in_progress`.

Per EB//QA/PRO/IQC/001 §6.1 the material is now in the **IQC quarantine area**. It is not store
stock and must not be issued to production. Nothing in `inventory_item_packagings` moves yet.

### 5.2 Document verification

One `inward_documents` row per document type: `dc`, `po_copy`, `invoice`, `coc`, `rohs`,
`packing_slip`, `test_report`, `msds`, `other` — each `verified | missing | waived`, with an
optional `document_id` pointing at the uploaded file (existing `documents` table, `kind` set to
the doc type) and a remark.

**CoC is a hard gate.** Per EB/QA/FRM/COC/006, "a lot must not be released to Store without a
corresponding CoC entry, unless a documented waiver is approved by the Quality Manager." So
`coc = missing` blocks the post-to-stock step, and `waived` requires a QM-approved quality event
recording who waived it and why.

### 5.3 Per-line material verification

Minimal always-required identity per line — MPN, manufacturer, internal part number, qty,
packaging, lot/batch number, date code. Then the verification flags:

| Flag                        | Result                          | Mismatch category (if failed) |
| --------------------------- | ------------------------------- | ----------------------------- |
| MPN / part marking          | `pending \| verified \| mismatch` | `mpn_mismatch`                |
| Manufacturer                | `pending \| verified \| mismatch` | `manufacturer_mismatch`       |
| Physical condition          | `pending \| verified \| mismatch` | `physical_condition`          |
| Lot information             | `pending \| verified \| mismatch` | `lot_info`                    |

Flagging any of these as `mismatch` raises a discrepancy note (§7) with `qty_affected` and
optional photos, and freezes **that line only**. The other lines on the inward carry on — the
demo's "simulate a wrong MPN / manufacturer / lot / date-code receipt for Component 1" is
exactly this, on one line.

**Shelf life**, captured when applicable (mandatory for `solder_paste_flux`, and for any part
with a declared shelf life):

```
shelf_life_applicable   bool
shelf_life_duration     int        -- e.g. 12
shelf_life_unit         enum       -- days | weeks | months | years
manufacturing_date      date
expiry_date             date       -- required when applicable
shelf_life_remarks      text
```

Rule enforced by the service: `expiry_date` in the past, or inside the buyer's minimum-remaining
window, raises a `shelf_life` discrepancy rather than silently accepting.

Additional checks the pack demands, carried as checklist items rather than columns so the list
can grow without a migration — package/footprint vs BOM, lead/terminal condition, packaging
(reel/tube/tray) integrity, date code within the acceptable window, **MSD label + humidity
indicator card + bag seal per J-STD-033** with floor-life logging if the bag is open, RoHS
documentation matching the part.

### 5.4 Quantity verification

Per line: `received_qty`, `accepted_qty`, `rejected_qty`, `damaged_qty`. Any variance against
`expected_qty` raises `qty_short` or `qty_excess`. Short supply within an agreed tolerance can be
accepted and the PO left open for the balance; excess needs a QM/purchase decision, never a
silent stocking of more than was bought.

---

## 6. Stage 5 — the GRN

### 6.1 Why one GRN per receipt

A GRN is the receiving org's legal acknowledgement of **one delivery from one supplier against
one PO** — that is what it gets matched against for three-way (PO / GRN / invoice) reconciliation.
Cutting one GRN per MPN would produce five GRNs for one truck, five numbers to reconcile against
one invoice, and no single object representing "what arrived that day". Every ERP models it as
header + lines. So: **`grns` header, `grn_lines` one row per MPN+lot.**

The per-MPN grain you want is still there, and it is where it matters: **the GRN line is the unit
of IQC, of disposition, and of stock posting.** A single MPN arriving as two lots is two GRN
lines, because the two lots can be inspected and dispositioned differently.

### 6.2 Contents

Header — GRN number (`number_sequences`, prefix `GRN/2026-27/`), inward, PO, vendor, receipt
date, received-by membership, status `draft → posted` (and `cancelled`).
Line — inward line, MPN identity, lot/batch, date code, received/accepted/rejected qty, UoM,
packaging, shelf-life snapshot, storage location, per-line status:

```
pending_iqc → under_inspection → passed → stocked
                              ↘ failed → dispositioned (→ stocked | closed)
```

A GRN is `posted` when its lines are cut and the paperwork is verified; posting a GRN does **not**
post stock. Stock waits for IQC (D5).

---

## 7. Discrepancy vs NCR — the model

Two genuinely different objects. Most factories keep both, and conflating them is the usual
mistake:

**Receipt discrepancy** — raised by store/gate during inward. The shipment does not match the
paperwork: short, excess, wrong MPN, wrong manufacturer, missing CoC, damaged carton, wrong lot.
It is a **commercial/logistics** problem, owned by purchase + store, resolved by getting the
balance, correcting the invoice, sending it back, or accepting the variance. It does not by itself
condemn the material.

**NCR** — raised by QC when material that *is* what the paperwork says is nonetheless **unfit for
use**: defects beyond AQL, expired shelf life, breached MSD bag. It is a **quality** problem,
owned by the **Quality Manager**, and it resolves into a formal **disposition** — use-as-is
(deviation), 100% sort/rework, RTV, or scrap — logged with justification, verifier and closure
date. That is EB/QA/FRM/MDL/005 exactly. It feeds CAPA and the supplier rating.

**Decision (D3): one table, `quality_events`, discriminated by `kind`.** The lifecycle is
identical (raise → route to QM → decide → close), the attachments are identical, the audit needs
are identical, and the numbering differs only by prefix (`DN/…` vs `NCR/…`). One table means one
approval flow to get right, and `WHERE kind = 'ncr'` gives the NCR register for free.

Routing rule:

- Stages 5.2–5.4 (documents, line verification, quantity) raise **`kind: 'discrepancy'`**.
- Stage 6 (IQC failure or borderline) raises **`kind: 'ncr'`**.
- Both route to the QM. A discrepancy that turns out to be a real quality defect gets an NCR
  raised **linked to it** via `parent_event_id`, never mutated into one — the link is what an
  auditor wants to see.

Blocking rule: an open event on a line blocks that line from progressing and from being stocked.
Other lines on the same inward proceed.

Dispositions, from the pack: `accept_as_is` (deviation, needs justification),
`sort_rework` (100% sort at the facility), `return_to_vendor`, `scrap`, `supplier_replace`.
`return_to_vendor` is the trigger for the RTV request in phase 2 (EB/QA/PRO/RTV/012 — linked NCR
number, PO number, part/lot, qty, defect description, disposition requested, QM approval).

---

## 8. Stage 6 — IQC

### 8.1 Shape

One `iqc_inspections` row per **GRN line** (so per MPN+lot), plus `iqc_checks` rows — one per
checklist item answered — and `iqc_checklist_templates` / `iqc_checklist_items` holding the
checklist **as data, keyed by material category**. The pack has three different forms already
(generic IIC/001, component CIIR/003, solder paste, PCB); templates as data means adding one is a
seed row, not a migration.

```
iqc_inspections
  grn_line_id, material_category, inspection_mode
  lot_size, sample_size, inspection_level, aql_major, aql_minor, accept_number, reject_number
  defects_critical, defects_major, defects_minor
  result: pending | accept | reject | accept_with_deviation | pending_qm
  inspector_membership_id, started_at, completed_at
```

### 8.2 v1 vs v2 (D4)

**v1** — the inspector enters sample size and defect counts, answers the checklist, and picks
accept/reject. The system stores the numbers and enforces the workflow, not the arithmetic.

**v2, no schema change** — two pure functions fill in what the inspector typed:

```
resolveSamplingPlan(materialCategory, lotSize) -> { sampleSize, inspectionLevel, aqlMajor, aqlMinor, ac, re }
evaluate(defects, plan)                        -> 'accept' | 'reject' | 'pending_qm'
```

from EB/QA/PRO/SP/002, ANSI/ASQ Z1.4 General Inspection Level II:

| Lot size      | Code | Sample | AQL 0.65 Ac/Re | AQL 1.5 Ac/Re |
| ------------- | ---- | ------ | -------------- | ------------- |
| 2 – 500       | E    | 13     | 0 / 1          | 1 / 2         |
| 501 – 1,200   | G    | 32     | 1 / 2          | 2 / 3         |
| 1,201 – 3,200 | H    | 50     | 1 / 2          | 3 / 4         |
| 3,201 – 10,000| J    | 80     | 2 / 3          | 5 / 6         |
| 10,001–35,000 | K    | 125    | 3 / 4          | 7 / 8         |
| 35,001–150,000| L    | 200    | 5 / 6          | 10 / 11       |

AQL by material type:

| Material type                | Critical | Major | Minor | Notes                                     |
| ---------------------------- | -------- | ----- | ----- | ----------------------------------------- |
| Bare PCB                     | 0        | 0.65  | 1.5   | bow/twist, hole registration              |
| Active components            | 0        | 0.65  | 1.5   | marking, lead condition, date code        |
| Passive components           | 0        | 1.0   | 2.5   | value marking, package integrity          |
| Connectors / mechanical      | 0        | 1.0   | 2.5   | fit, plating, physical damage             |
| Moisture-sensitive devices    | 0        | 0.65  | 1.5   | + bag seal, humidity indicator, floor life |
| Solder paste / flux / chem.  | —        | —     | —     | **100% CoC review, no sampling**          |

Two rules that fall out of the table: **critical AQL is 0 for everything** — one critical defect
rejects the lot, regardless of sample result — and `solder_paste_flux` uses
`inspection_mode = 'full_document_review'`, skipping sampling and requiring CoC + viscosity +
expiry instead.

**Phase 2, still no schema change:** the Z1.4 switching rules — tightened automatically after 2
rejects in 5 consecutive lots and until 5 consecutive passes; reduced only after 10 consecutive
accepts with QM approval; new supplier or new part never starts reduced. That is a counter per
`(vendor_org, mpn_key)` read by `resolveSamplingPlan`, stored on `iqc_inspections.inspection_level`
which v1 already persists.

### 8.3 Outcome

`accept` → line `passed` → post to stock. `reject` → NCR → QM disposition. `pending_qm` →
borderline, QM decides (EB//QA/PRO/IQC/001 §6.8). Nothing is stocked on a `reject` unless the QM
dispositions it `accept_as_is` or `sort_rework`.

### 8.4 Posting to stock

For each `passed` GRN line, in one transaction: upsert `inventory_items` on
`(org_id, mpn_key)` — allocating the internal part number if the part is new — upsert
`inventory_item_packagings` for the arriving packaging form and add `accepted_qty`, write an
`inventory_item_events` row citing the `grn_line_id`, set the line to `stocked`, and write the
`audit_log` row. Idempotent on `grn_line_id`: a retried post must not double the quantity.

---

## 9. Permissions and segregation of duty (D6)

New permissions on the existing model — no parallel role system:

| Permission              | Holder            | Grants                                              |
| ----------------------- | ----------------- | --------------------------------------------------- |
| `po:create`, `po:issue` | purchase          | raise and issue POs                                 |
| `po:respond`            | vendor side       | accept/reject an incoming PO                        |
| `inward:receive`        | gate / security   | gate entry, DC match, start the inward              |
| `inward:verify`         | store             | document + line + quantity verification, cut the GRN |
| `quality:inspect`       | IQC inspector     | perform the inspection, record defects              |
| `quality:disposition`   | **Quality Manager** | disposition a quality event, approve a CoC waiver  |

Two service-enforced rules, cheap now and painful to retrofit:

- **The member who raised a quality event cannot disposition it.**
- **The inspector cannot approve their own reject** — disposition requires
  `quality:disposition` held by a different membership.

Every transition writes an `audit_log` row in the same transaction as the change.

---

## 10. Worked example

Azoox Technologies (buyer) orders from Sunrise Electronics (registered vendor).

**1. PO** — `PO/2026-27/00184`, expected 22 Sep 2026, ship-to Plant 1, three lines:

| # | MPN                | Manufacturer | Category           | Qty     | UoM | Packaging | Unit price |
| - | ------------------ | ------------ | ------------------ | ------- | --- | --------- | ---------- |
| 1 | STM32F103C8T6      | ST           | active_component   | 2,000   | pcs | tray      | ₹ 182.00   |
| 2 | GRM188R71H104KA93D | Murata       | passive_component  | 20,000  | pcs | reel      | ₹ 0.62     |
| 3 | LOCTITE GC10       | Henkel       | solder_paste_flux  | 10      | jar | jar       | ₹ 4,100.00 |

**2. Vendor accepts** → `inwards` created, status `expected`, three `inward_lines` with
expected qty 2,000 / 20,000 / 10.

**3. Gate, 22 Sep** — gate searches `PO/2026-27/00184`, gets the expected inward, matches the
supplier's DC `SE/DC/4471` and the carton count. Records DC number, invoice `SE/INV/2291`,
vehicle `MH12 AB 4471`, 4 cartons. Status → `in_progress`. Material goes to IQC quarantine.

**4. Documents** — DC ✅, PO copy ✅, invoice ✅, RoHS ✅, packing slip ✅.
**CoC missing for line 3.** → discrepancy `DN/2026-27/00093`, category `doc_missing`, line 3,
routed to the QM. The paste cannot be released to store until the QM waives it or Sunrise sends
the CoC.

**5. Line verification**

- **Line 1 (STM32)** — marking says `STM32F103C8T6`, matches. Manufacturer ✅. Physical ✅.
  Lot `L2609A`, date code `2617` — inside the 24-month window ✅. Not MSD-classified for this
  package, so no bag check. All four flags `verified`.
- **Line 2 (Murata cap)** — the reel label reads **`GRM188R71H104KA93J`**, not `…KA93D`. Gate
  flags **MPN mismatch** → discrepancy `DN/2026-27/00094`, category `mpn_mismatch`,
  qty_affected 20,000, photo attached, line 2 frozen. Lines 1 and 3 continue.
- **Line 3 (solder paste)** — shelf life applicable ✅, 6 months, mfg 01 Aug 2026, expiry
  01 Feb 2027, remarks "cold chain intact, 4 °C on arrival". Physical ✅.

**6. Quantity** — line 1: 2,000 received, matches. Line 2: frozen. Line 3: **9 jars, not 10** →
discrepancy `DN/2026-27/00095`, `qty_short`, qty_affected 1.

**7. QM dispositions**

- `DN/00094` (wrong MPN) → **`return_to_vendor`**. Line 2 closed, never stocked; RTV to Sunrise,
  replacement reel requested. PO line 2 stays open for the balance.
- `DN/00095` (9 of 10 jars) → **`accept_as_is`**, justification "balance jar to follow on next
  dispatch, production need is 6". PO line 3 stays open for 1.
- `DN/00093` (missing CoC) → **`accept_as_is` with waiver**, justification "Henkel batch CoC
  emailed, hard copy to follow; logged in the CoC log as waived", approved by the QM. Recorded
  against the CoC row as `waived`.

**8. GRN** — `GRN/2026-27/00219` posted against the inward, **two** lines (line 2 excluded):

| # | MPN           | Lot    | Date code | Received | Accepted | Rejected | Location   | Status       |
| - | ------------- | ------ | --------- | -------- | -------- | -------- | ---------- | ------------ |
| 1 | STM32F103C8T6 | L2609A | 2617      | 2,000    | —        | —        | WH1/R3/B12 | pending_iqc  |
| 2 | LOCTITE GC10  | H4471  | —         | 9        | —        | —        | COLD/S2    | pending_iqc  |

**9. IQC**

- **GRN line 1** — active component, lot size 2,000 → sample size **50** (code H), critical AQL 0,
  major 0.65 (Ac/Re **1/2**), minor 1.5 (Ac/Re **3/4**). Inspector runs the 10-item component
  checklist: 1 minor found (slight tray scuff, cosmetic), 0 major, 0 critical. 1 minor ≤ Ac 3 →
  **accept**. Accepted qty 2,000.
- **GRN line 2** — solder paste, `inspection_mode = full_document_review`, **no sampling**:
  CoC (waived, ref the QM approval), viscosity within spec, expiry 01 Feb 2027 > today →
  **accept**. Accepted qty 9.

**10. Stock posted** — two `inventory_item_packagings` rows credited (+2,000 tray; +9 jar), two
`inventory_item_events` rows citing `grn_line_id`. `STM32F103C8T6` was already stocked, so the
existing item is reused; `LOCTITE GC10` is new to Azoox, so it is created and gets
`IPN-000418` allocated in the same transaction. Both GRN lines → `stocked`.

**Net result:** 2,000 MCUs and 9 jars of paste in inventory, 20,000 capacitors on their way back
to Sunrise under an NCR-linked RTV, one PO still open for 20,000 caps and 1 jar, and a complete
audit trail from bin `WH1/R3/B12` back to Sunrise's lot `L2609A`.

---

## 11. Schema (DBML)

```dbml
// =====================================================================
//  XOR Enterprise — Inward flow: PO -> gate -> GRN -> IQC -> inventory
//  Paste at dbdiagram.io. Existing tables shown as stubs for the refs.
// =====================================================================

// ---------------------------------------------------------------------
//  Existing base (stubs)
// ---------------------------------------------------------------------

Table organizations {
  id uuid [pk]
  Note: 'A tenant. Both buyer and vendor are orgs — every vendor is registered (D1).'
}

Table memberships {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  Note: 'A user within an org. Every actor column below points here, ON DELETE SET NULL, so a departed member does not take the history with them.'
}

Table components {
  id uuid [pk]
  mpn text
  manufacturer text
  Note: 'Global, source-confirmed MPN catalog. The link from every line below is NULLABLE — an uncatalogued part must still be orderable and receivable.'
}

Table inventory_items {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  mpn_key text
  internal_part_number text
  Note: 'Existing. The terminal of this flow: upserted on (org_id, mpn_key) when a GRN line passes IQC.'
}

Table inventory_item_packagings {
  id uuid [pk]
  inventory_item_id uuid [ref: > inventory_items.id]
  packaging component_packaging
  quantity integer
  Note: 'Existing. quantity += grn_lines.accepted_qty on post.'
}

Table inventory_item_events {
  id uuid [pk]
  inventory_item_id uuid [ref: > inventory_items.id]
  grn_line_id uuid [ref: > grn_lines.id, null]
  Note: 'Existing, gains grn_line_id — the ONLY new column on an existing table. It is what makes the bin traceable back to the supplier lot.'
}

Table documents {
  id uuid [pk]
  org_id uuid [ref: > organizations.id]
  filekey text
  kind text
  Note: 'Existing upload table. DC / PO copy / invoice / CoC scans live here; kind carries the doc type.'
}

Table number_sequences {
  id uuid [pk]
  kind number_sequence_kind
  series text
  next_value bigint
  prefix text
  Note: 'Existing. Gains kinds: purchase_order, grn, discrepancy_note, ncr, rtv_request. Allocation bumps under a row lock in the inserting transaction, so numbers are gap-free.'
}

// ---------------------------------------------------------------------
//  Enums (new — added to shared/constants + db/schema/enums.ts)
// ---------------------------------------------------------------------

Enum purchase_order_status {
  draft
  issued
  accepted
  rejected
  closed      // fully received, or short-closed by the buyer
  cancelled
}

Enum material_category {
  bare_pcb
  active_component
  passive_component
  connector_mechanical
  solder_paste_flux
  msd                    // moisture-sensitive device — adds J-STD-033 checks
  consumable
}

Enum inward_status {
  expected        // PO accepted, nothing has arrived
  in_progress     // gate matched the DC; material sits in IQC quarantine
  verified        // docs + lines + quantities done, ready to cut the GRN
  completed       // GRN posted
  cancelled
}

Enum inward_document_type {
  dc
  po_copy
  invoice
  coc
  rohs
  packing_slip
  test_report
  msds
  other
}

Enum inward_document_status {
  pending
  verified
  missing
  waived          // QM-approved only; requires a quality_events row
}

Enum verification_result {
  pending
  verified
  mismatch
}

Enum shelf_life_unit {
  days
  weeks
  months
  years
}

Enum grn_status {
  draft
  posted
  cancelled
}

Enum grn_line_status {
  pending_iqc
  under_inspection
  passed
  failed
  dispositioned   // failed, but the QM allowed a path forward
  stocked         // terminal happy path
  closed          // terminal without stocking (RTV / scrap)
}

Enum inspection_mode {
  sampling               // AQL per Z1.4
  full_document_review   // solder paste / flux / chemicals — 100% CoC, no sampling
}

Enum iqc_result {
  pending
  accept
  reject
  accept_with_deviation
  pending_qm             // borderline; QM decides (IQC procedure §6.8)
}

Enum iqc_check_result {
  pass
  fail
  na
}

Enum quality_event_kind {
  discrepancy   // shipment vs paperwork — commercial, store/purchase owned
  ncr           // material unfit for use — quality, QM owned
}

Enum quality_event_source {
  inward_doc
  inward_line
  inward_qty
  iqc
}

Enum quality_event_category {
  mpn_mismatch
  manufacturer_mismatch
  physical_condition
  lot_info
  shelf_life
  qty_short
  qty_excess
  damage
  doc_missing
  iqc_defect
}

Enum quality_event_severity {
  critical      // safety hazard or total functional failure — zero acceptance
  major
  minor
}

Enum quality_event_status {
  open
  under_review
  dispositioned
  closed
  cancelled
}

Enum quality_disposition {
  accept_as_is        // deviation; justification mandatory
  sort_rework         // 100% sort at the facility
  return_to_vendor    // triggers the RTV request (phase 2)
  scrap
  supplier_replace
}

// ---------------------------------------------------------------------
//  1. Inbound purchase order
// ---------------------------------------------------------------------

Table purchase_orders {
  id                        uuid [pk]
  buyer_org_id              uuid [not null, ref: > organizations.id]
  vendor_org_id             uuid [not null, ref: > organizations.id]
  po_number                 text [not null, note: 'PO/2026-27/00184 — from number_sequences, allocated in the inserting transaction']
  status                    purchase_order_status [not null, default: 'draft']
  currency                  char(3) [not null, default: 'INR']
  expected_delivery_date    date
  ship_to_address_id        uuid [note: 'existing addresses table']
  payment_terms             text
  notes                     text
  po_document_id            uuid [ref: > documents.id, null, note: 'the buyer signed PDF, when one is attached']
  rejection_note            text [note: 'REQUIRED when the vendor rejects; null otherwise']
  issued_by_membership_id   uuid [ref: > memberships.id, null]
  responded_by_membership_id uuid [ref: > memberships.id, null]
  issued_at                 timestamptz
  responded_at              timestamptz
  created_at                timestamptz [not null, default: `now()`]
  updated_at                timestamptz [not null, default: `now()`]

  indexes {
    (buyer_org_id, po_number) [unique, name: 'uq_po_buyer_number']
    (id, buyer_org_id) [unique, name: 'uq_po_id_buyer']
    (vendor_org_id, status) [name: 'idx_po_vendor_inbox']
    (buyer_org_id, status)
  }
  Note: 'The buyer raises this on a REGISTERED vendor; the vendor accepts or rejects in-app, and acceptance creates the expected inward in the same transaction. Distinct from po_pi_agreements, which is project-and-quote scoped and deliberately has no lines. uq_po_id_buyer exists so child tables can point a composite FK at (po_id, buyer_org_id) and cannot claim an owner the PO does not have.'
}

Table purchase_order_lines {
  id                  uuid [pk]
  purchase_order_id   uuid [not null, ref: > purchase_orders.id]
  buyer_org_id        uuid [not null, note: 'denormalized; half of the composite FK to uq_po_id_buyer']
  line_no             integer [not null]
  component_id        uuid [ref: > components.id, null, note: 'ON DELETE SET NULL — losing the catalog row must not delete the order']
  mpn                 text [not null, note: 'kept raw for display']
  mpn_key             text [not null, note: 'normalize(mpn) — stored locally because component_id is nullable, same rule as inventory_items']
  manufacturer        text
  description         text
  material_category   material_category [not null, note: 'LOAD-BEARING: selects the IQC checklist template and the AQL row downstream']
  ordered_qty         numeric(18,4) [not null]
  uom                 text [not null, default: 'pcs']
  packaging           component_packaging
  unit_price          numeric(18,4)
  expected_date       date [note: 'per-line schedule; overrides the header when set']
  created_at          timestamptz [not null, default: `now()`]
  updated_at          timestamptz [not null, default: `now()`]

  indexes {
    (purchase_order_id, line_no) [unique, name: 'uq_po_line_no']
    (id, purchase_order_id) [unique, name: 'uq_po_line_id_po']
    mpn_key
  }
  Note: 'One row per MPN ordered. A line is closed when sum(received) across every inward meets ordered_qty, or the buyer short-closes it — which is what lets one PO be delivered in several trucks.'
}

// ---------------------------------------------------------------------
//  2. Inward — the expected receipt and the gate entry
// ---------------------------------------------------------------------

Table inwards {
  id                      uuid [pk]
  org_id                  uuid [not null, ref: > organizations.id, note: 'the RECEIVING org — every query here is scoped by it']
  purchase_order_id       uuid [not null, ref: > purchase_orders.id]
  vendor_org_id           uuid [not null, ref: > organizations.id]
  inward_number           text [not null, note: 'IN/2026-27/00311']
  status                  inward_status [not null, default: 'expected']
  expected_date           date [note: 'copied from the PO at acceptance — what the gate dashboard sorts by']

  // --- Gate entry: filled when the truck actually arrives ---
  dc_number               text
  dc_date                 date
  invoice_number          text
  vehicle_number          text
  carton_count            integer
  gate_entry_at           timestamptz
  gate_entry_by_membership_id uuid [ref: > memberships.id, null]

  quarantine_location     text [note: 'the IQC quarantine area the material sits in until release — per IQC procedure 6.1 it is NOT store stock yet']
  remarks                 text
  verified_at             timestamptz
  verified_by_membership_id uuid [ref: > memberships.id, null]
  created_at              timestamptz [not null, default: `now()`]
  updated_at              timestamptz [not null, default: `now()`]

  indexes {
    (org_id, inward_number) [unique, name: 'uq_inwards_org_number']
    (id, org_id) [unique, name: 'uq_inwards_id_org']
    (org_id, status) [name: 'idx_inwards_org_status']
    purchase_order_id [name: 'idx_inwards_po', note: 'the gate search: find the expected receipt by PO']
    (org_id, expected_date)
  }
  Note: 'Created automatically when the vendor ACCEPTS the PO, so the gate always has something to search for before the truck arrives. Several inwards may point at one PO (partial deliveries). The gate columns stay null until arrival — an expected inward with a dc_number is a contradiction, and the service enforces that they are set together with the expected -> in_progress transition.'
}

Table inward_lines {
  id                       uuid [pk]
  inward_id                uuid [not null, ref: > inwards.id]
  org_id                   uuid [not null, note: 'denormalized for the composite FK to uq_inwards_id_org']
  purchase_order_line_id   uuid [not null, ref: > purchase_order_lines.id]
  line_no                  integer [not null]

  // --- Identity: minimal, always-required fields only ---
  component_id             uuid [ref: > components.id, null]
  mpn                      text [not null]
  mpn_key                  text [not null]
  manufacturer             text
  material_category        material_category [not null]
  packaging                component_packaging
  uom                      text [not null, default: 'pcs']
  lot_number               text
  date_code                text

  // --- Quantities ---
  expected_qty             numeric(18,4) [not null]
  received_qty             numeric(18,4)
  accepted_qty             numeric(18,4)
  rejected_qty             numeric(18,4)
  damaged_qty              numeric(18,4)

  // --- Verification flags (5.3). A `mismatch` raises a quality_event and freezes THIS line only. ---
  mpn_verification         verification_result [not null, default: 'pending']
  manufacturer_verification verification_result [not null, default: 'pending']
  physical_verification    verification_result [not null, default: 'pending']
  lot_verification         verification_result [not null, default: 'pending']
  qty_verification         verification_result [not null, default: 'pending']

  // --- Shelf life. Mandatory for solder_paste_flux and any part with a declared life. ---
  shelf_life_applicable    boolean [not null, default: false]
  shelf_life_duration      integer
  shelf_life_unit          shelf_life_unit
  manufacturing_date       date
  expiry_date              date [note: 'REQUIRED when applicable; already-expired or inside the minimum-remaining window raises a shelf_life discrepancy']
  shelf_life_remarks       text

  // --- MSD, per IPC/JEDEC J-STD-033 (only meaningful when category = msd) ---
  msd_level                text
  msd_bag_seal_intact      boolean
  msd_humidity_indicator_ok boolean
  msd_floor_life_started_at timestamptz [note: 'set when the bag is opened, so floor life is logged rather than remembered']

  is_blocked               boolean [not null, default: false, note: 'derived: an open quality_event on this line. Denormalized so the list query does not need a NOT EXISTS per row.']
  remarks                  text
  verified_by_membership_id uuid [ref: > memberships.id, null]
  verified_at              timestamptz
  created_at               timestamptz [not null, default: `now()`]
  updated_at               timestamptz [not null, default: `now()`]

  indexes {
    (inward_id, line_no) [unique, name: 'uq_inward_line_no']
    (id, inward_id) [unique, name: 'uq_inward_line_id_inward']
    purchase_order_line_id [name: 'idx_inward_lines_po_line', note: 'sum(received_qty) per PO line = what closes the PO']
    mpn_key
  }
  Note: 'One row per MPN expected in THIS delivery, cloned from the PO line at acceptance. The verification columns are the four toggles the gate/store person drives, plus quantity. Additional checks that are not decision-carrying (footprint vs BOM, lead condition, packaging integrity) live as iqc_checks rows, not columns, so the list can grow without a migration.'
}

Table inward_documents {
  id             uuid [pk]
  inward_id      uuid [not null, ref: > inwards.id]
  org_id         uuid [not null]
  doc_type       inward_document_type [not null]
  status         inward_document_status [not null, default: 'pending']
  document_id    uuid [ref: > documents.id, null, note: 'the uploaded scan; null when the type is recorded as missing']
  reference_no   text [note: 'the number printed on the paper — DC no, invoice no, CoC no']
  remarks        text
  verified_by_membership_id uuid [ref: > memberships.id, null]
  verified_at    timestamptz
  created_at     timestamptz [not null, default: `now()`]

  indexes {
    (inward_id, doc_type) [unique, name: 'uq_inward_doc_type']
  }
  Note: 'The document checklist for a receipt, one row per type. CoC is a HARD GATE: per the Material CoC Log, a lot must not be released to Store without a CoC entry unless the QM waives it — so status = missing blocks the post-to-stock step, and status = waived requires a QM-dispositioned quality_events row recording who waived it and why.'
}

// ---------------------------------------------------------------------
//  3. GRN — one per receipt, one line per MPN+lot (D2)
// ---------------------------------------------------------------------

Table grns {
  id            uuid [pk]
  org_id        uuid [not null, ref: > organizations.id]
  inward_id     uuid [not null, ref: > inwards.id]
  purchase_order_id uuid [not null, ref: > purchase_orders.id]
  vendor_org_id uuid [not null, ref: > organizations.id]
  grn_number    text [not null, note: 'GRN/2026-27/00219']
  status        grn_status [not null, default: 'draft']
  receipt_date  date [not null]
  received_by_membership_id uuid [ref: > memberships.id, null]
  posted_at     timestamptz
  remarks       text
  created_at    timestamptz [not null, default: `now()`]
  updated_at    timestamptz [not null, default: `now()`]

  indexes {
    (org_id, grn_number) [unique, name: 'uq_grns_org_number']
    (id, org_id) [unique, name: 'uq_grns_id_org']
    inward_id [unique, name: 'uq_grns_inward', note: 'one GRN per receipt — that is the whole point of D2']
    (org_id, receipt_date)
  }
  Note: 'The legal acknowledgement of ONE delivery from ONE vendor against ONE PO — the object three-way (PO/GRN/invoice) matching runs on. A GRN per MPN would give five numbers to reconcile against one invoice and no single record of what arrived that day. POSTING A GRN DOES NOT POST STOCK: stock waits for IQC (D5).'
}

Table grn_lines {
  id                 uuid [pk]
  grn_id             uuid [not null, ref: > grns.id]
  org_id             uuid [not null]
  inward_line_id     uuid [not null, ref: > inward_lines.id]
  line_no            integer [not null]

  component_id       uuid [ref: > components.id, null]
  mpn                text [not null]
  mpn_key            text [not null]
  manufacturer       text
  material_category  material_category [not null]
  lot_number         text
  date_code          text
  uom                text [not null, default: 'pcs']
  packaging          component_packaging

  received_qty       numeric(18,4) [not null]
  accepted_qty       numeric(18,4) [not null, default: 0]
  rejected_qty       numeric(18,4) [not null, default: 0]

  // Snapshot, not a live read of inward_lines: the GRN is a document, and its shelf-life
  // statement must not change when someone edits the receipt afterwards.
  shelf_life_applicable boolean [not null, default: false]
  manufacturing_date  date
  expiry_date         date

  storage_location   text [note: 'where it lands on release — WH1/R3/B12']
  status             grn_line_status [not null, default: 'pending_iqc']
  stocked_at         timestamptz
  inventory_item_id  uuid [ref: > inventory_items.id, null, note: 'set on post; also the idempotency marker so a retried post cannot double the quantity']
  created_at         timestamptz [not null, default: `now()`]
  updated_at         timestamptz [not null, default: `now()`]

  indexes {
    (grn_id, line_no) [unique, name: 'uq_grn_line_no']
    (id, grn_id) [unique, name: 'uq_grn_line_id_grn']
    (inward_line_id, lot_number) [unique, name: 'uq_grn_line_inward_lot']
    (org_id, status) [name: 'idx_grn_lines_org_status', note: 'the IQC worklist: status = pending_iqc']
    mpn_key
  }
  Note: 'ONE ROW PER MPN + LOT — the per-MPN grain, placed where it matters: this is the unit of IQC, of disposition, and of stock posting. One MPN arriving as two lots is two rows, because the two lots can be inspected and dispositioned differently.'
}

// ---------------------------------------------------------------------
//  4. IQC
// ---------------------------------------------------------------------

Table iqc_checklist_templates {
  id                uuid [pk]
  org_id            uuid [ref: > organizations.id, null, note: 'null = platform default, so a new tenant inspects correctly on day one; a row with org_id overrides it']
  material_category material_category [not null]
  code              text [not null, note: 'EB/QA/FRM/CIIR/003']
  name              text [not null]
  inspection_mode   inspection_mode [not null, default: 'sampling']
  revision          text [not null, default: '1.0']
  is_active         boolean [not null, default: true]
  created_at        timestamptz [not null, default: `now()`]

  indexes {
    (org_id, material_category, revision) [unique, name: 'uq_iqc_template']
  }
  Note: 'The checklist is DATA, not code. The quality pack already ships three different forms (generic IIC/001, component CIIR/003, solder paste, PCB) and will ship more — as data, adding one is a seed row instead of a migration. Revisioned rather than edited in place, because an inspection must stay readable against the checklist that was in force when it ran.'
}

Table iqc_checklist_items {
  id           uuid [pk]
  template_id  uuid [not null, ref: > iqc_checklist_templates.id]
  seq          integer [not null]
  code         text [not null, note: 'stable key — PART_MARKING, DATE_CODE_WINDOW, MSD_BAG_SEAL, PKG_INTEGRITY, ROHS_DOC, LEAD_CONDITION …']
  label        text [not null, note: 'Part marking matches PO / approved MPN']
  severity     quality_event_severity [not null, default: 'major', note: 'what a failure of THIS item counts as when tallied against Ac/Re']
  is_mandatory boolean [not null, default: true]

  indexes {
    (template_id, seq) [unique]
    (template_id, code) [unique]
  }
}

Table iqc_inspections {
  id                 uuid [pk]
  org_id             uuid [not null, ref: > organizations.id]
  grn_line_id        uuid [not null, ref: > grn_lines.id]
  template_id        uuid [ref: > iqc_checklist_templates.id, null]
  material_category  material_category [not null]
  inspection_mode    inspection_mode [not null, default: 'sampling']

  // --- The sampling plan. v1: typed by the inspector. v2: filled by
  //     resolveSamplingPlan(category, lotSize) from ANSI/ASQ Z1.4 Level II.
  //     Same columns either way — which is why v2 is not a migration (D4). ---
  lot_size           numeric(18,4)
  sample_size        integer
  inspection_level   text [note: 'normal | tightened | reduced — Z1.4 switching rules, phase 2, no schema change']
  sample_size_code   text [note: 'E, G, H, J, K, L']
  aql_major          numeric(4,2)
  aql_minor          numeric(4,2)
  accept_number      integer [note: 'Ac']
  reject_number      integer [note: 'Re']

  defects_critical   integer [not null, default: 0, note: 'critical AQL is 0 for every material type: one critical defect rejects the lot regardless of the sample result']
  defects_major      integer [not null, default: 0]
  defects_minor      integer [not null, default: 0]

  result             iqc_result [not null, default: 'pending']
  remarks            text
  inspector_membership_id uuid [ref: > memberships.id, null]
  started_at         timestamptz
  completed_at       timestamptz
  created_at         timestamptz [not null, default: `now()`]
  updated_at         timestamptz [not null, default: `now()`]

  indexes {
    grn_line_id [unique, name: 'uq_iqc_grn_line', note: 'one inspection per GRN line; a re-inspection after rework is a new GRN line, not a second inspection of the same one']
    (org_id, result) [name: 'idx_iqc_org_result']
    inspector_membership_id
  }
  Note: 'One inspection per GRN line, so per MPN+lot. solder_paste_flux uses inspection_mode = full_document_review and leaves the sampling columns null — the pack requires 100% CoC review, viscosity and expiry instead of a sample.'
}

Table iqc_checks {
  id             uuid [pk]
  inspection_id  uuid [not null, ref: > iqc_inspections.id]
  item_id        uuid [ref: > iqc_checklist_items.id, null]
  code           text [not null, note: 'copied from the item so the answer survives a template revision']
  label          text [not null]
  result         iqc_check_result [not null]
  severity       quality_event_severity
  remarks        text
  created_at     timestamptz [not null, default: `now()`]

  indexes {
    (inspection_id, code) [unique]
  }
  Note: 'One row per checklist item answered. code and label are copied rather than joined, so an inspection stays readable after the template is revised — the record must not change meaning retroactively.'
}

// ---------------------------------------------------------------------
//  5. Quality events — discrepancy notes and NCRs in ONE table (D3)
// ---------------------------------------------------------------------

Table quality_events {
  id                 uuid [pk]
  org_id             uuid [not null, ref: > organizations.id]
  event_number       text [not null, note: 'DN/2026-27/00094 or NCR/2026-27/00031 — same series machinery, different prefix per kind']
  kind               quality_event_kind [not null]
  source             quality_event_source [not null]
  category           quality_event_category [not null]
  severity           quality_event_severity [not null]
  status             quality_event_status [not null, default: 'open']

  // --- Subject: exactly one of these is set, per the source. Enforced by a CHECK
  //     constraint, not by convention, because "which line is on hold" is the query
  //     the whole blocking rule depends on. ---
  inward_id          uuid [ref: > inwards.id, null]
  inward_line_id     uuid [ref: > inward_lines.id, null]
  inward_document_id uuid [ref: > inward_documents.id, null]
  grn_line_id        uuid [ref: > grn_lines.id, null]
  iqc_inspection_id  uuid [ref: > iqc_inspections.id, null]
  vendor_org_id      uuid [ref: > organizations.id, null, note: 'denormalized: supplier rejection rate and RTV closure time are reported off this column']

  qty_affected       numeric(18,4)
  title              text [not null]
  description        text [not null]

  // --- Disposition. The QM's decision, per the Material Disposition Log. ---
  disposition        quality_disposition
  justification      text [note: 'REQUIRED for accept_as_is — a deviation without a written reason is the thing audits fail on']
  disposition_at     timestamptz
  dispositioned_by_membership_id uuid [ref: > memberships.id, null, note: 'must differ from raised_by_membership_id — segregation of duty, D6']

  parent_event_id    uuid [ref: > quality_events.id, null, note: 'a discrepancy that turns out to be a real quality defect gets an NCR raised LINKED to it, never mutated into one — the link is what an auditor wants to see']

  raised_by_membership_id uuid [ref: > memberships.id, null]
  raised_at          timestamptz [not null, default: `now()`]
  closed_at          timestamptz
  created_at         timestamptz [not null, default: `now()`]
  updated_at         timestamptz [not null, default: `now()`]

  indexes {
    (org_id, event_number) [unique, name: 'uq_quality_events_org_number']
    (org_id, kind, status) [name: 'idx_quality_events_worklist', note: 'the QM inbox, and the NCR register (kind = ncr)']
    inward_line_id [name: 'idx_quality_events_inward_line', note: 'is this line blocked?']
    grn_line_id
    (vendor_org_id, kind) [name: 'idx_quality_events_vendor', note: 'supplier quality rating input']
  }
  Note: 'ONE table for both objects (D3). A discrepancy is store/purchase-owned and about paperwork mismatch (short, excess, wrong MPN, missing CoC); an NCR is QM-owned and about material being unfit for use. Same lifecycle, same attachments, same audit needs, same numbering machinery — so one table, one approval flow, and WHERE kind = ? for each register. Stages 5.2-5.4 raise discrepancies; IQC failure raises NCRs. An open event blocks ITS line and nothing else.'
}

Table quality_event_attachments {
  id          uuid [pk]
  event_id    uuid [not null, ref: > quality_events.id]
  document_id uuid [not null, ref: > documents.id]
  caption     text
  created_at  timestamptz [not null, default: `now()`]

  indexes {
    (event_id, document_id) [unique]
  }
  Note: 'Defect photos and inspection data — the RTV procedure requires them referenced on the NCR before a return is authorized.'
}
```

### 11.1 What changes on existing tables

Only two things, both additive:

1. `inventory_item_events` gains a nullable `grn_line_id` — the link that makes a bin traceable
   back to the supplier lot.
2. `NUMBER_SEQUENCE_KINDS` gains `purchase_order`, `grn`, `discrepancy_note`, `ncr`, and
   (phase 2) `rtv_request`.

Everything else is new tables. Nothing in `src/db/schema/po-pi.ts`, `shipments.ts` or
`inventory.ts` is modified — per CLAUDE.md §3, a feature does not reshape the base to bolt itself on.

---

## 12. Feature layout

```
src/features/purchasing/     purchase-orders: buyer routes + vendor routes (respond)
src/features/inward/         inwards, inward_lines, inward_documents, gate entry, verification
src/features/grn/            grns, grn_lines, posting to stock
src/features/quality/        quality_events (discrepancy + NCR), dispositions
src/features/iqc/            templates, inspections, checks, the sampling engine (v2)
```

Each is the standard file set (`routes` / `controller` / `service` / `repository` / `schema` /
`types` / `dto` / `docs` / `index`), factory functions with injected deps, DB access only through
`req.db`, every endpoint registered in `<feature>.docs.ts` and wired into
`buildOpenApiDocument()`.

Suggested build order — each slice is independently demoable:

1. **PO** — raise, issue, vendor accept/reject; acceptance creates the inward.
2. **Gate + inward** — search by PO, DC match, start, document checklist.
3. **Line + qty verification** — the four flags, shelf life, mismatch flagging.
4. **Quality events** — raise, QM inbox, disposition, blocking rule.
5. **GRN** — cut and post from a verified inward.
6. **IQC v1** — templates seeded, inspection recorded, accept/reject.
7. **Post to stock** — the gated inventory upsert + event.
8. Then: sampling engine, switching rules, RTV, supplier quality KPIs.

---

## 13. Open items / phase 2

- **RTV** (EB/QA/PRO/RTV/012 + the RTV checksheet): `rtv_requests` linked to the NCR, with the
  8-item pre-return checksheet, debit note, return shipment tracking, and the rule that Store
  releases material only against a signed request.
- **Z1.4 switching rules** — the per-`(vendor, mpn_key)` accept/reject streak that drives
  normal/tightened/reduced.
- **Supplier quality KPIs** — rejection rate, RTV closure time, feeding the Approved Vendor List
  rating (Eb-5.13). The `quality_events.vendor_org_id` index is there for this.
- **CAPA** linkage from NCRs (Eb-5.8).
- **Multi-plant / multi-warehouse** — `ship_to_address_id` and free-text locations are enough for
  now; a real warehouse master is a separate plan. Since written, that plan has landed as
  `docs/32-locations-plant-to-bin-hierarchy.md` (the masters, now shipped) and
  `docs/35-global-inventory-plan.md`, which is where the IQC release stops crediting stock in place
  and posts through one authoritative path instead.
- **Notification/chat** on PO issue, gate arrival, and QM assignment — reuse the existing `chat`
  and notification paths rather than inventing one.
