# 28 — Order management & dispatch (OMS)

**Status:** Phase 1 (schema) and Phase 2 (vendor dispatch) are **built and live** as of migration
0081. The vendor side is complete: V1, V2, V3, V5, V6 and the one transition endpoint (D19), plus
the customer reads C1, C2, C5. Not built: C7 (receive) and C8 (issues), Phase 3b (carrier tracking,
D8) and Phase 5 (invoicing, D1/D5). Passages below written as "will" or "NEW" are kept as the
design rationale that led here — §11 and §13.4 carry the authoritative done/not-done state.
**Scope:** component sourcing first; the model is service-agnostic and applies unchanged to
fabrication and assembly.
**Supersedes:** decision #3 of `docs/12-razorpay-payments-plan.md` §13 ("one tax invoice per
order") — see D1.

---

## 1. Where the system stands

| #   | Step                                            | Tables                                                                  | State        |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------- | ------------ |
| 1   | BOM upload → project created                    | `projects`, `cs_projects`, `bom_files`, `bom_line_items`                | built        |
| 2   | Enrichment prices lines, Elecbits auto-forwards | `bom_quote_lines`, `bom_quote_offers`, `bom_quote_org_selections`       | built        |
| 3   | Customer shares the RFQ                         | `rfq_recipients`                                                        | built        |
| 4   | Vendors quote, owner forwards                   | `bom_quote_offers`, `bom_quote_org_selections`                          | built        |
| 5   | Customer accepts per line (multi-vendor)        | `bom_quote_lines.accepted_org_selection_id`                             | built        |
| 6   | PO → PI, per vendor                             | `po_pi_agreements`                                                      | built        |
| 7   | Checkout, per vendor                            | `orders`, `order_items` (one per MPN), `order_installments`              | built        |
| 8   | Pay installments                                | `payments`, `payment_events`, `receipts`                                | built        |
| 9   | Fulfilment handler                              | `createCsFulfilmentHandler` — superseded by shipments (§8)              | replaced     |
| 10  | Tax invoice, refunds, credit notes              | `invoices`, `invoice_items`, `credit_notes`, `refunds` — commented out  | stub         |
| 11  | Dispatch, delivery, receiving                   | `shipments`, `shipment_items`, `shipment_events`                        | dispatch and delivery **built**; receiving (C7) **not built** |

### 1.1 Three facts that shape this plan

- **No order ever reached `fulfilled`.** The value existed in `ORDER_STATUSES` — migration 0081
  rebuilt the type and removed it — but the
  settlement rules only ever emit `paid` or `partially_paid`
  (`payment.settlement.rules.ts`), and nothing else writes it.
- **`order_items.installment_id` is always null.** `OrderItemDraft` omits it
  (`checkout.types.ts:18`), and every installment checkout creates is `kind: 'financial'`
  (`payment.checkout.service.ts`). The milestone linkage designed in `docs/12` §2.5 was never
  wired.
- **Installments are fixed at checkout.** User-chosen, capped at 12 by the checkout schema,
  and paid strictly in sequence (`INSTALLMENT_OUT_OF_ORDER`). They are pure money splits and
  know nothing about what has shipped.

So an order already has multiple installments, and they are the customer's own schedule. This
plan leaves them exactly as they are: money and goods run as two schedules, joined only by value
(D11, §7).

---

## 2. Target flow, end to end

```mermaid
flowchart TD
    A["PO → PI accepted<br/>po_pi_agreements"] --> B["Checkout<br/>orders + order_items + installments<br/>the customer's own split"]
    B --> C["Customer pays installment 1<br/>payments → receipts"]
    C --> D["Vendor procures stock"]
    D --> E["Vendor creates shipment<br/>allocates qty per order_item"]
    E --> G{"Release rule"}
    G -->|before_dispatch| H{"amount_paid covers<br/>dispatched value?"}
    H -->|no| H2["Blocked until the next<br/>installment is paid"]
    H -->|yes| I["Vendor dispatches<br/>carrier · AWB · e-way bill"]
    G -->|on_delivery| I
    I --> J["In transit<br/>shipment_events"]
    J --> K["Delivered"]
    K --> L["Customer receives & inspects<br/>accepted / rejected qty"]
    L --> N{"All qty shipped<br/>or short-closed?"}
    N -->|no| E
    N -->|yes| O["fulfilment_status = received"]
    O --> P{"Schedule fully paid?"}
    P -->|yes| Q["order status = closed"]
```

---

## 3. One order, not two

Every ERP converges on the same shape:

> **Sales order** (what, at what price, on what terms) → **shipments** (physical, many) →
> **invoices** (for goods, usually one per shipment) → **payments** (advance, or against
> invoices).

There is therefore **one** order. "OMS" is not a second order table — it is the existing
`orders` row viewed together with its shipments, invoices and payments.

### 3.1 The confusion is already encoded in the schema

`orders.status` holds two independent axes in one enum: `partially_paid` / `paid` describe
**money**, `fulfilled` describes **goods**. Once an order ships in parts, it is routinely
_fully paid but half shipped_, or _fully shipped but 30% paid_ — and a single enum cannot
represent either. Split it:

| Column              | Values                                                                                   | Axis      |
| ------------------- | ---------------------------------------------------------------------------------------- | --------- |
| `status`            | `draft` · `open` · `closed` · `cancelled` · `expired`                                    | lifecycle |
| `payment_status`    | `unpaid` · `partially_paid` · `paid`                                                     | money     |
| `fulfilment_status` | `unfulfilled` · `partially_dispatched` · `dispatched` · `partially_delivered` · `delivered` · `partially_received` · `received` | goods     |

`closed` means paid **and** fully *received*, or short-closed — closing depends on inspection, not
delivery (§13.0 I). The two are a week apart on a real order, which is why the fulfilment axis
carries `partially_received` and `received` above.

**Backfill** is unambiguous, because no row ever held `fulfilled`:

| Current `status`   | → `status`  | → `payment_status`             | → `fulfilment_status` |
| ------------------ | ----------- | ------------------------------ | --------------------- |
| `draft`            | `draft`     | `unpaid`                       | `unfulfilled`         |
| `awaiting_payment` | `open`      | `unpaid`                       | `unfulfilled`         |
| `partially_paid`   | `open`      | `partially_paid`               | `unfulfilled`         |
| `paid`             | `open`      | `paid`                         | `unfulfilled`         |
| `cancelled`        | `cancelled` | from `amount_paid`             | `unfulfilled`         |
| `expired`          | `expired`   | `unpaid`                       | `unfulfilled`         |

A paid historical order stays `open` / `unfulfilled`. That is honest: it has genuinely not
been fulfilled through the system.

Keeping `cancelled` and `expired` on `status` means `uq_active_order_per_project_seller`, whose
predicate is `status not in ('cancelled', 'expired')`, means exactly what it did before: the
predicate is unchanged and `closed` still holds the slot (D10).

It is not untouched, though. Because the migration **rebuilds** the `order_status` type to drop the
money values (§13.3), the index has to be dropped before the column is cast to `text` and recreated
after it is cast back — a partial index cannot survive its predicate column changing type. Same
predicate, same behaviour, but it is two more statements in the migration, not zero.

### 3.2 Naming

The schema noun is **`shipment`**: one physical consignment. "Dispatch" is the _event_ of a
shipment leaving (`status = dispatched`, `dispatched_at`). The UI can still say "Dispatch";
one noun in the schema avoids having to "dispatch the dispatch".

### 3.3 What each status means, and when it changes

Three axes because an order answers three separate questions, and only the first can END it:

- **lifecycle** — is this agreement still running?
- **payment** — how much money has arrived?
- **fulfilment** — how far have the goods got?

**Lifecycle — `orders.status`**

| Value | Set when | Set by | What it gates |
|---|---|---|---|
| `draft` | The order row exists but checkout has not completed | checkout | Nothing is payable; no shipment may be created |
| `open` | Checkout completed (today's `awaiting_payment`, `partially_paid` and `paid` all become this) | checkout | The only state where money may be taken and shipments created |
| `closed` | Nothing further is expected — fully paid **and** fully received, or short-closed | settlement / receiving / short-close | Refuses new shipments and new payments. Does **not** free the one-live-order slot (D10) |
| `cancelled` | Voided before anything shipped | customer or vendor | Frees the one-live-order slot; releases every allocation |
| `expired` | An unpaid checkout lapsed past `expires_at` | the reconciliation sweep | Frees the slot; the customer re-checkouts |

**Payment — `orders.payment_status`**

| Value | Set when | Set by |
|---|---|---|
| `unpaid` | No installment settled yet | settlement |
| `partially_paid` | Some settled, `amount_paid < total_amount` | settlement |
| `paid` | `amount_paid = total_amount` | settlement |
| `refunded` / `partially_refunded` | **Phase 5**, mirroring the values `payments.status` already has | refunds |

**Fulfilment — `orders.fulfilment_status`** — recomputed from `shipment_items` inside every
shipment transition, never written by hand:

| Value | Meaning |
|---|---|
| `unfulfilled` | Nothing dispatched yet |
| `partially_dispatched` | Some quantity has left, some has not |
| `dispatched` | Every ordered quantity has left (minus short-closed) |
| `partially_delivered` | Some shipments delivered, others still moving |
| `delivered` | Every shipment delivered |
| `partially_received` | Some delivered shipments inspected, others not yet |
| `received` | Every shipment inspected — the state closing depends on (§13.0 I) |

**Why lifecycle is not redundant.** `fulfilment_status` says how far the goods got; it cannot say
the order was cancelled before anything shipped, expired unpaid, or short-closed with 4% never to
arrive. It is also the column `uq_active_order_per_project_seller` and the payability check read —
they need one answer to "is this order live", not two.

### 3.4 A 1,000,000-unit box build, shipped over months

The case that stresses the model: one order, twelve consignments, a chip shortage, an inspection
rejection and a design change in the middle.

| Moment | lifecycle · payment · fulfilment |
|---|---|
| Checkout, the customer's own installment schedule raised | `open` · `unpaid` · `unfulfilled` |
| Advance paid | `open` · `partially_paid` · `unfulfilled` |
| Shipment 1 of 12 dispatched (80k units) | `open` · `partially_paid` · `partially_dispatched` |
| Shipment 1 delivered, 2% rejected on inspection | `open` · `partially_paid` · `partially_delivered` |
| Shipments 2–11 run for months | unchanged — the axes absorb it |
| Last shipment dispatched | `open` · `partially_paid` · `dispatched` |
| Last shipment delivered and received | `open` · `paid` · `delivered` |
| Nothing outstanding | `closed` · `paid` · `delivered` |

The edge cases, and where each one lands:

| # | Edge case | Answer |
|---|---|---|
| 1 | 40k units never ship — the MCU is on 52-week lead | Short-close: `order_items.cancelled_quantity`, then `closed`. Needs a `closed_reason` (`completed` vs `short_closed`), otherwise a short-closed order is indistinguishable from a complete one |
| 2 | The customer pauses the programme for a design change | **A hold, not a lifecycle value.** A held order is still open and must resume. `held_at` + `hold_reason` are on `orders`; the dispatch gate refuses a held order (`ORDER_ON_HOLD`) while planning — create and edit — stays available |
| 3 | 2% rejected at inspection — wrong date code, suspect parts | Recorded on `shipment_items` (`rejected_qty`), then **re-shipped** (D9): a replacement allocation outside the ordered-quantity ceiling, with a resolution state so the order can still close. Refunds and credit notes wait for Phase 5 |
| 4 | A consignment is undeliverable and comes back | Shipment `returned`; its quantity returns to `remainingQty` and fulfilment recomputes. No order status changes |
| 5 | Refund after a short-close | `payment_status` gains `refunded` / `partially_refunded` in Phase 5 |
| 6 | Delivered but the customer never inspects | Nothing closes the order and `on_delivery` money stalls — auto-receive after N days, or an escalation (review finding 15) |
| 7 | The customer wants out after 8 shipments | Cancelling is not available once goods have moved: short-close the remainder and refund |
| 8 | Units ship to three assembly sites | Per-shipment `ship_to`. If a third org receives, who may call receive is D4's open question |
| 9 | The programme crosses a financial year | Numbering is per (kind, series), so a new FY series continues cleanly; each consignment still needs its own e-way bill |
| 10 | The vendor substitutes an approved alternate mid-programme | `shipment_items.shipped_mpn` records what actually shipped; whether the customer may reject it needs an acceptance rule, since `cs_projects.alternate` is only a project-level policy |

### 3.5 Statuses deliberately NOT added

| Rejected value | Why |
|---|---|
| `backordered`, `awaiting_stock` | A line-level fact (`remainingQty`), not the order's state |
| `in_transit` on the order | Belongs to the shipment's `trackingStatus` (docs/29 §12.3); an order with 12 shipments is in several transit states at once |
| `on_hold` in the lifecycle enum | A hold is temporary and does not end the order — a flag keeps `open` meaning "live" |
| ~~`partially_received` / `received`~~ | **Now added** — closing depends on inspection, not delivery (§13.0 I) |
| `fulfilled` (today's unused value) | Replaced by the fulfilment axis, which can express "half shipped" |

---

## 4. How it works in the real world (India, B2B goods)

- **The vendor dispatches.** It holds the stock and is already the seller of record —
  `orders.seller_org_id`.
- **A tax invoice is issued at or before removal of goods**, so a partially shipped order
  produces **one tax invoice per shipment**, not one per order.
- **An e-way bill** is required per consignment above the prescribed value, and **an e-invoice
  (IRN)** per invoice if the vendor is above the turnover threshold. Both are per shipment.
- **Large orders ship as stock arrives** — 10k MPNs in one consignment, 10k in the next.
- **Some lines never fully ship.** Offers already carry `insufficient_stock`; the remainder is
  short-closed and refunded or credited.
- **The buyer inspects on receipt.** For electronic components that means date codes,
  counterfeit risk and packaging (reel vs cut tape). Rejected quantity becomes a return,
  replacement or credit.
- **Terms are advance plus balance.** Vendor profiles already record this as
  `commercialTerms.paymentAdvancePct` / `paymentAfterDeliveryPct`.

Thresholds and statutory specifics change; confirm them with finance before the invoice
phase.

---

## 5. Schema

### 5.1 Linkage

```
project
 ├─< po_pi_agreements            per vendor                          existing
 └─< orders                      per vendor, one live                existing — status split
      ├─< order_items            per MPN                             existing — + cancelled_quantity
      │     └─< shipment_items >─┐                                   NEW
      ├─< shipments ─────────────┘                                   NEW
      │     ├─< shipment_events                                      NEW
      │     ├─< shipment_documents >── documents (+ document_shares)  NEXT PHASE (D15)
      │     └─< invoices          tax_invoice                        PHASE 2 — + shipment_id
      │           └─< invoice_items                                  PHASE 2
      └─< order_installments     the customer's own split            existing — UNCHANGED (D11)
            └─< payments ── receipts                                 existing
```

### 5.2 `shipments` — one physical consignment

| Field                                                               | Purpose                                                                                      |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `order_id`                                                          | The order this ships against. `RESTRICT` — a shipment is a legal record, like the order.     |
| `project_id`, `org_id`, `seller_org_id`                             | Denormalised for tenant scoping and the vendor's dispatch inbox.                              |
| `shipment_number`                                                   | From `number_sequences` (`kind = shipment`), as orders and receipts already are.               |
| `status`                                                            | §6.                                                                                          |
| `ship_from_snapshot`, `ship_to_snapshot`                            | Frozen addresses. Per shipment, not inherited — see below.                                   |
| `carrier`, `tracking_number`, `tracking_url`                        | AWB / LR and where to follow it.                                                             |
| `e_way_bill_number`, `e_way_bill_valid_until`                       | India, per consignment.                                                                      |
| `packages`                                                          | jsonb: count, weight, dimensions.                                                            |
| `ready_at`, `dispatched_at`, `expected_delivery_at`, `delivered_at`, `received_at` | One timestamp per transition.                                                 |
| actor membership per transition                                     | Who RECORDED the transition, never who carried the goods (that is `carrier` + `tracking_number`). Same pattern as `po_pi_agreements`; `ON DELETE SET NULL`. **NULL is meaningful:** a carrier feed marked it — a Delhivery / Blue Dart webhook or poll — so no person acted and the matching `shipment_events` row carries `source = 'carrier'` with a null actor. A vendor marking delivery by hand (the `deliver` action, carrier with no integration) writes their membership; the customer's inspector writes theirs at receive. Same idiom as `inventory_item_events`. |

**`ship_to` is a snapshot per shipment**, defaulting from `orders.shipping_snapshot`. Large
buyers split deliveries across sites, and for assembly the components go to the assembler,
not the customer. A different state of delivery can also change the place of supply on that
shipment's invoice — which **v1 knowingly does not recompute** (D17). Pinning the address to the
consignment is what makes that correctable later: every shipment already records where it actually
went, so re-taxing when invoices land (D1, Phase 5) needs no history to be reconstructed.

### 5.3 `shipment_items` — quantity allocation

| Field                                                         | Purpose                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `shipment_id`, `order_item_id`                                | Unique together: a line appears once per shipment.                                          |
| `quantity`                                                    | How many of that line go in this consignment. `> 0`.                                        |
| `shipped_mpn`, `manufacturer`                                 | What actually shipped — an approved alternate may differ from what was ordered (`cs_projects.alternate`). |
| `date_code`, `lot_number`, `country_of_origin`, `packaging`   | Component traceability — see below.                                                         |
| `received_qty`, `accepted_qty`, `rejected_qty`, `rejection_reason` | Filled at inspection (§6).                                                           |

**Why `date_code` is captured** (D13). It is the manufacturer's "when was this made" marking,
printed on the part and on the reel or tray label — usually `YYWW` (`2531` = 2025, week 31).
It sits on the CONSIGNMENT rather than the order line because it describes the reel that
actually arrived: the same MPN turns up with a different date code in the next shipment.
Three things depend on it, and each is a reason a customer rejects at inspection (D9):

- **Age.** Solderability degrades and moisture-sensitive parts have shelf lives; purchase
  terms routinely say "date code not older than 12–24 months".
- **Counterfeits.** Mismatched, impossible or sanded-off date codes across one reel are the
  classic tell.
- **Traceability.** When a batch is recalled or fails in the field, this is what says which
  units are affected.

**`received_qty` vs `accepted_qty`** are deliberately two columns, not one. `received < quantity`
means units were lost or destroyed in transit — a carrier claim, and the vendor still owes the
difference. `accepted < received` means the units arrived and failed incoming QC — the vendor's
problem, resolved by D9. Collapsing them would make a short delivery indistinguishable from a
rejection, and the two go to different counterparties. `rejected_qty` is derivable from the other
two but is stored so `rejection_reason` and `resolution` have a quantity to attach to.

**`resolution` and `replacement_of_shipment_item_id` ship inert in v1.** The columns are in the
first migration, but nothing writes them until C7's accept/reject and the replacement flow are
built — read the schema as the destination, not as a feature that exists. They stay in rather than
following `shipment_documents` out (D15) because they are two nullable columns on a table already
being created, not a table and an enum of their own, and because the close rule depends on
`resolution`: an order closes only once every rejection reads `replaced`, `written_off` or
`pending_credit` (D9, §13.0 I). Drop the column and a rejected quantity has no terminal state.

### 5.4 `shipment_events` — append-only timeline

The same pattern as `payment_events`: every status change, carrier scan and note, with a
`source` (`vendor` · `carrier` · `platform`), an optional location, `occurred_at`, the actor,
and a raw payload. Status transitions write here in the same transaction as the shipment
update.

### 5.5 Changes to existing tables

| Table                | Change                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `orders`             | Status split (§3.1).                                                                                  |
| `order_items`        | `cancelled_quantity` — what was short-closed and will never ship.                                     |
| `order_installments` | **No change** (D11). The release rule is one column on `orders`; a shipment never touches the schedule. |
| `invoices` (PHASE 2) | `shipment_id` (nullable). One live `tax_invoice` per shipment, enforced by a partial unique index.    |
| `invoice_items`      | Built from the shipment's `shipment_items`, priced from their `order_items`.                          |

Shipped and delivered quantity per line are **derived** by summing `shipment_items`, not
stored — they would be a second source of truth for a number the allocation already holds.

### 5.6 Documents — **next phase (D15)**

Packing list, e-way bill, certificate of conformance, test reports and the invoice PDF are
ordinary `documents` rows, placed on the project for the customer through `document_shares`
(`docs/26`). No new file store, in this phase or the next.

`shipment_documents (shipment_id, document_id, kind)` — the row that would say which consignment
a file belongs to — is **deferred** (D15). In v1 a vendor's paperwork still reaches the customer,
as an ordinary project document share; it is simply not pinned to a shipment.

### 5.7 The invariant that must not race

```
Σ shipment_items.quantity  (over shipments not cancelled AND not returned)
  +  order_items.cancelled_quantity
  ≤  order_items.quantity
```

**`returned` belongs in that exclusion, not just `cancelled`.** An earlier wording here said only
"non-cancelled", which contradicted §12.3's `allocatedQty` and the `return` action's rule that a returned
consignment's quantity "returns to `remainingQty`". If the ceiling counted a returned consignment
while the screen showed its units as available, the two would disagree and the units could never be
re-shipped.

It spans rows, so it cannot be a `CHECK` constraint. Two members of the vendor org creating
shipments at the same moment would both pass a read-then-write check and over-allocate. **Built and
proven** — two concurrent connections were verified to serialize, the second blocking on the first's
lock rather than summing allocations it could not see. The
shipment transaction must lock the affected `order_items` rows `FOR UPDATE` before summing.

**Replacements are the one exception** (D9). Units re-shipped against a rejected quantity carry
`shipment_items.replacement_of_shipment_item_id` and are left out of the sum — the ordered quantity
was already allocated by the consignment that was rejected, and counting them twice would make
re-shipping impossible.

That pointer is therefore **`ON DELETE RESTRICT`**, not `SET NULL`. It is the only thing marking a
row as a replacement, so nulling it would quietly return that row to the ceiling above and
over-count what has shipped — the invariant failing silently, which is the worst way for it to
fail. Deleting a consignment that has been re-shipped against is refused; the way out is
`cancelled`, which releases the allocation and keeps the history.

### 5.8 What an order line is, per service (D12)

Allocation is `shipment_items.quantity` against `order_items.quantity`, so it only means something
where the line's quantity is a countable physical thing. Today it is, for exactly one service.

| Service | `order_items` today | Allocatable? |
|---|---|---|
| **Component sourcing** | **One line per MPN** (per accepted offer): `name` = MPN, `description` = the part description, `tax_code` = HSN, `quantity` = the ordered quantity, `unit` = `NoS`, `unit_amount` = per-unit price in paise (FX-converted), `ref_type` = `bom_quote_offer`, `ref_id` = the offer, `metadata` = source, packaging, original currency and price, FX rate | **Yes.** Ten MPNs are ten lines, each with a real count |
| **PCB fabrication** | **One placeholder line**: `ref_type` = `fab_project`, `name` = the project, `quantity: 20` hardcoded, `unit_amount` = `DUMMY_FAB_AMOUNT` | Not until the line carries **boards** |
| **PCB assembly** | The same placeholder shape, `ref_type` = `assembly_project` | Not until the line carries **assembled boards** |
| **Box build** | **One line** (`boxbuild.checkout.ts`, since `main`): `ref_type` = `boxbuild_project`, `name` = the project, `quantity` = `total_units`, `unit_amount` = the accepted offer's total ÷ units, `metadata` = boards count, total units, accepted offer id | **Yes** — `quantity` is finished units, a countable physical thing |

How many lines each contributor emits — and how many of them can ship — is D14.

What a `shipment_items` row then holds:

| Service | One row is | `quantity` | Traceability |
|---|---|---|---|
| Component sourcing | Part of one MPN line | 600 of the 1,000 ordered | `shipped_mpn`, `manufacturer`, `date_code`, `lot_number`, `country_of_origin`, `packaging` — all meaningful |
| Fabrication | Part of the board line | 200 of 500 bare boards | No MPN; lot, country, and the panel or batch |
| Assembly | Part of the assembled-board line | 200 of 500 assembled boards | Serial numbers matter more than MPN |
| Box build | Part of the **finished-unit** line | 80,000 of 1,000,000 units | Serial ranges, not date codes |

---

## 6. Shipment lifecycle

```mermaid
stateDiagram-v2
    [*] --> draft: vendor creates, allocates qty
    draft --> ready_to_dispatch: vendor packs
    draft --> cancelled
    ready_to_dispatch --> dispatched: carrier, AWB, e-way bill, tax invoice
    ready_to_dispatch --> cancelled
    dispatched --> delivered: vendor / carrier confirms
    dispatched --> returned: undeliverable
    delivered --> received: customer inspects
    received --> [*]
```

| Transition                     | Who                  | Gate                                                                                  |
| ------------------------------ | -------------------- | ------------------------------------------------------------------------------------- |
| create / allocate              | vendor               | Order is `open`; allocation within §5.7.                                              |
| → `ready_to_dispatch`          | vendor               | —                                                                                     |
| → `dispatched`                 | vendor               | Carrier and tracking present; under `before_dispatch`, `amount_paid` must cover the dispatched value including this shipment (§7.1). A **held** order is refused (§3.3). The e-way bill is recorded when sent but never demanded — its threshold is unsettled (D19). |
| → `delivered`                  | vendor (later: carrier webhook) | —                                                                          |
| → `received`                   | customer             | Every item has `accepted_qty + rejected_qty = received_qty`. **Not built in v1 (C7).** |
| → `cancelled`                  | vendor               | Only before dispatch. Releases its allocation.                                        |

`orders.fulfilment_status` is recomputed in the same transaction as every transition, using `≥`
rather than `=` (D20). **Built and verified.**

---

## 7. Payments ↔ dispatch

### 7.1 Rules (D11 — two schedules, joined by value)

1. **The money schedule is the customer's own.** The installments chosen at checkout, capped at
   12, paid strictly in sequence. A shipment never creates, resizes or reorders one, and
   `order_installments` gains no `shipment_id`.
2. **The goods schedule is the vendor's.** As many shipments as stock allows — four installments
   and twelve consignments is an ordinary order, not an edge case.
3. **They meet only through value.** Three figures derived from `shipment_items` × their order
   line's `unit_amount`: `dispatchedValue`, `deliveredValue`, `acceptedValue`. Read against
   `orders.amount_paid`, they answer one question — is the money ahead of the goods, or behind?
4. **The release rule is an order-level policy**, frozen at checkout from the vendor's terms:
   - `on_delivery` — nothing gates dispatch. The customer pays their schedule; the order cannot
     close until it is fully paid and everything is received.
   - `before_dispatch` — the vendor may dispatch only within what has been paid:
     `amount_paid ≥ dispatchedValue including this shipment`. Pay 25%, ship 25%.
5. **Short-close** cancels the unshipped quantity and the unpaid installments covering it. Money
   already paid for quantity that will never arrive is a refund or credit — Phase 5 (D5).
6. **A rejection moves no money in v1** (D9): the vendor re-ships.

### 7.2 Worked example — four installments, twelve shipments

₹20,00,000 order, the customer's own 4-way split, shipped as stock arrives. Pre-tax.

```
Money — fixed at checkout           Goods — as stock arrives
  #1  ₹5,00,000  paid                 S1   ₹1,80,000  dispatched
  #2  ₹5,00,000  paid                 S2   ₹1,50,000  dispatched
  #3  ₹5,00,000  pending              …
  #4  ₹5,00,000  pending              S12  ₹1,60,000

before_dispatch, at S7:  paid ₹10,00,000  ≥  dispatched ₹9,40,000    → ships
                 at S8:  paid ₹10,00,000  <  dispatched ₹10,80,000   → blocked until #3 is paid
on_delivery:             no gate — the schedule runs on its own dates
```

Nothing is carved, so the four rows the customer agreed to stay four rows, and sequential payment
keeps working untouched. Per-shipment money appears only in Phase 5, where each shipment gets its
tax invoice and payments reconcile to invoices by amount, the advance applied pro-rata (D1).

---

## 8. Blast radius on existing code

| Area                                     | Impact                                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `payment.settlement.rules.ts`            | **Done.** `CaptureDecision.orderStatus` → `orderPaymentStatus`; a capture no longer touches `status`, so paying the last installment stops ending the order (§13.0 I).      |
| `payment.settlement.repository.ts`       | **Done.** The settlement write sets `payment_status`, not `status`.                                      |
| `payment.checkout.service.ts`            | **Done.** Checkout writes `status: 'open'` + `payment_status: 'unpaid'`; the payability check (`ORDER_NOT_PAYABLE`) reads both axes. Sequencing unchanged (D11).            |
| `payment.order.repository.ts`            | **Done.** The expiry sweep matched `awaiting_payment`, which no longer exists as a live value: now `status = 'open' AND payment_status = 'unpaid'` — the same set of rows. The two live-order lookups (`notInArray(status, ['cancelled','expired'])`) are untouched: both values survive, and `closed` still holds the slot (D10). |
| `payment.dto.ts`                         | **Done.** `status` passes straight through and the two new axes are added beside it. It briefly carried a `toOrderLifecycle` shim to tolerate the dead values; rebuilding the type (§13.3) removed the need for it, so the mapper is gone — a type that cannot hold a stale value needs no code to translate one. |
| Order responses and filters              | **Done** for the payments summary: `status` narrows to the lifecycle enum and `paymentStatus` / `fulfilmentStatus` are added. **Frontend contract change** — a client switching on `awaiting_payment` / `partially_paid` / `paid` must move to `paymentStatus`. |
| `uq_active_order_per_project_seller`     | **Done.** Same predicate and same behaviour — but it was dropped and recreated around the type rebuild (§3.1), not left untouched. |
| Checkout payload `installments`          | Unchanged; the cap stays where it is.                                                                     |
| `docs/12` §13 decision #3                | Superseded by D1.                                                                                          |
| Fulfilment handler (PHASE 2 stub)        | **Done.** Replaced by shipments. The "fulfil on payment" idea does not fit goods that ship over weeks.    |

---

## 9. Decisions

### D1 — One tax invoice per shipment. **Recommended as required.**

For goods, the tax invoice follows removal of goods, so an order that ships twice is invoiced
twice. `docs/12` decided one tax invoice per order; that holds only for single-shipment orders
and is superseded here.

### D2 — Split `orders.status` into lifecycle, payment and fulfilment. **Decided — built (0081).**

A single enum cannot represent a partially shipped, partially paid order (§3.1).

### D3 — Default release rule is `on_delivery`. **Decided.**

`orders.release_rule`, frozen at checkout, defaulting to **`on_delivery`**: goods are never
blocked by money. The vendor dispatches when stock is ready, the customer pays their own
schedule, and the two meet only in the value figures (D11).

**Why not `before_dispatch` as the default.** It needs a commercial term nobody captures yet —
the vendor profile carries `paymentAdvancePct` and `paymentAfterDeliveryPct`, neither of which
says "this consignment may not leave until it is paid for". Defaulting to a gate the terms cannot
express would block dispatches on a rule no vendor agreed to.

**The gate is built, but inert.** §7.1's coverage check shipped with the `dispatch` action (D19) and
simply always passes under `on_delivery`. Because the rule is a per-order column rather than a
platform setting, switching an order — or a future vendor tier — to `before_dispatch` is a value
change, not a migration.

**Not keyed on `payment_status`.** `partially_paid` is true after ₹1 and after 90%, so it cannot
say whether THIS consignment is covered. The gate compares value: Σ dispatched value ≤
`amount_paid` (§7.1).

### D4 — v1 ships directly from vendor to customer. **Recommended.**

A shipment belongs to exactly one order. True consolidation — Elecbits receiving from five
vendors and sending the customer one box — needs inbound shipments per order and an outbound
consignment spanning several orders. That is a different model; snapshot-based `ship_from` /
`ship_to` keep it possible without building it now.

### D5 — Short-close brings refunds and credit notes into scope. **Open.**

Both are commented out as PHASE 2 today. Partial fulfilment cannot be completed without them.

### D6 — Money flow and vendor payouts. **Open — confirm with finance before the invoice phase.**

Checkout collects through the platform's Razorpay account while the vendor is the seller of
record. That makes the platform a collector on the seller's behalf, which brings vendor
payouts (commission, holding funds until delivery) and e-commerce-operator tax obligations. It
decides who issues each tax invoice and when a vendor is paid.

### D7 — Where the PI lives. **Open.**

`docs/12` designed the PI as `invoices.type = proforma`, issued at checkout. The PI as built
lives on `po_pi_agreements` (`pi_document_key`, snapshots, status). When `invoices` is
re-enabled for tax invoices, the `proforma` type is likely redundant and should be dropped
rather than carried as a second PI.

### D8 — Where tracking data comes from. **Open.**

Full tracking needs carrier scans, not only what the vendor types. Options: one **aggregator**
(Shiprocket, ClickPost, AfterShip — one integration, many carriers, one webhook format) or
**direct carrier APIs** (Delhivery, Blue Dart, DTDC — one integration each). Either way the API
surface in docs/29 §12 does not change: provider statuses are normalised onto one `TrackingStatus`
vocabulary (docs/29 §12.3), arrive through a webhook or a polling worker (docs/29 §12.6), and land as
`shipment_events` with `source = carrier`. Recommendation: vendor-entered events in v1, then one
aggregator — vendors ship with whatever carrier they already use, which no single carrier API
covers.

### D9 — How a rejected quantity is resolved. **Decided for v1: re-ship. Refunds later.**

Inspection already records `rejected_qty` per line (§5.3). What that quantity is WORTH is a separate
question, and it has three possible endings: the vendor **re-ships** the units, the customer is
**refunded**, or the customer takes a **credit note** against a future order.

**v1 does re-shipment only.** In B2B electronics the buyer wants the parts, not the money — a
rejected reel holds up a build line, and a refund does not. Refunds and credit notes stay in Phase 5
with D5 and D6, where they need finance anyway.

Four things follow, and none of them is optional:

1. **A replacement ships OUTSIDE the ordered quantity.** §5.7 caps allocation at
   `order_items.quantity`, so a replacement for 2,000 rejected units has nothing left to allocate.
   `shipment_items` needs `replacement_of_shipment_item_id`, and replacement quantity must be
   excluded from that ceiling — otherwise re-shipping is impossible, which is the whole decision.
2. **A rejection needs a resolution state**, or an order with one bad reel never closes (§13.0 I).
   Minimum: `pending_replacement · replaced · pending_credit · written_off` on `shipment_items`.
   v1 writes the first two; `pending_credit` is the parking space Phase 5 picks up.
3. **The vendor cannot always re-ship** — the part is obsolete, or on a 52-week lead. v1 then
   short-closes that quantity and leaves the resolution at `pending_credit`. It must NOT report the
   order as cleanly completed while money is owed for goods that never arrived (`closed_reason`,
   §13.0 J).
4. **A replacement is not a second sale.** It carries no new tax invoice — it moves on a delivery
   challan, still needs its own e-way bill, and must not create a new installment. Phase 5's
   invoicing has to know the difference, or the customer is billed twice for one unit.

**This also argues for `on_delivery` in D3.** Under `before_dispatch` the customer has already paid
for the 2% that gets rejected, so re-shipment is them waiting on goods they financed. Under
`on_delivery` the schedule simply runs on its own dates while the re-ship happens, and the common
case needs no money movement at all.

### D10 — One live order per vendor per project, forever. **Decided.**

`closed` does **not** free the `uq_active_order_per_project_seller` slot: the predicate stays
`status not in ('cancelled','expired')`, exactly as it is today, and so do the two repository
lookups that mirror it. One order per (project, vendor) for the life of the project, the same rule
`po_pi_agreements` follows.

The cost is that a repeat production run on the same project, from the same vendor, needs a new
project rather than a second order. That is the trade accepted for keeping "which order is THE
order for this vendor" answerable without a date range.

### D11 — Installments and shipments stay separate. **Decided.**

The customer's checkout split is left alone: no `shipment_id` on `order_installments`, no carving,
no re-sequencing, no relaxation of `INSTALLMENT_OUT_OF_ORDER`. Four installments and twelve
shipments is the normal case, and turning that into fifteen installment rows the customer never
agreed to is not an improvement.

Money and goods meet through **value**, not rows (§7.1): `amount_paid` against the dispatched,
delivered and accepted value. The release rule becomes a coverage gate on dispatch rather than
"pay this shipment's installment".

What this gives up: a receipt cannot say "this paid for shipment 3". That mapping is Phase 5's,
where a shipment has its own tax invoice and payments reconcile to invoices by amount. Until then,
a partly-paid order is exact about the total and silent about which box it belonged to — which is
what an advance already is.

### D12 — What actually ships, per service. **Decided.**

The deliverable is not always the thing that is priced (§5.8):

- **Component sourcing** — one line per MPN, quantity in pieces. Every line ships.
- **Fabrication** — bare boards. **Assembly** — assembled boards. Quantity is boards, once their
  checkouts emit real lines instead of today's `quantity: 20` placeholder (§13.0 H).
- **Box build — the same shape as assembly: `quantity = totalUnits`, the fully built product.**
  Pricing stays per category — the eight quote lines are the money, and checkout stays at project
  level per vendor with the customer's own installment choice (D11) — but what physically moves is
  the finished unit. "40% of Testing & Validation" cannot be put in a box.

**The consequence: an order's lines are of two kinds.** Goods lines carry a countable quantity and
can be allocated to a shipment; money-only lines (firmware programming, testing and validation,
tooling, freight) are billed and never leave the building. Shipments allocate against goods lines
only, and §5.7's invariant sums only those.

**Mechanism: none yet, deliberately (D16).** The plan was `order_items.shippable`, a boolean each
contributor sets on its goods lines — preferred over a `goods` value on `line_type`, which would
conflate what is billed with what moves. It is not added, because box build turned out to emit ONE
line rather than one per priced category (D14), so the eight `BOX_BUILD_LINE_KINDS` never become
order lines at all. With every service emitting exactly one goods line, and component sourcing
emitting N of them, **every order line in v1 is goods** — the flag would be a column that is always
true. D16 has the full argument and the trigger for revisiting it.

**Left open:** serial numbers for assembled boards and finished units. v1 records them in
`lot_number`; a `serial_numbers` jsonb on `shipment_items` is the obvious home if per-unit
traceability is needed for warranty or returns.

### D13 — `date_code` is free text, with no format constraint. **Decided.**

Why the column exists at all is in §5.3: age limits, counterfeit detection, and recall
traceability, all of them grounds for rejection at inspection.

**No `CHECK`, and no `YYWW` regex.** `YYWW` is the common case, not the only one — `YYWWD`,
`YWW`, `25W31` and manufacturer-specific schemes all occur, and a distributor passes the
marking through exactly as printed. A format constraint would refuse a legitimate reel and
block receiving over a label the vendor did not choose. **`DDMMYYYY` is the wrong idea
entirely:** a date code is what is stamped on the part, not a calendar date, and rewriting it
into one destroys the evidence — a mis-parsed code is the thing a counterfeit check looks for.

**What we do instead:** bound it at the Zod boundary (trimmed, 1–16 characters) and treat
`YYWW` as a display convention — the UI best-effort parses it into "week 31 of 2025" and an
age in months, and shows the raw string when it cannot. If age limits ever need enforcing in
the backend, that is a derived `manufactured_on` date alongside the raw code, never a
replacement for it.

### D14 — One goods line per order, for every service except component sourcing. **Decided.**

`CheckoutContributor.buildItems` returns `Promise<OrderItemDraft[]>` — a plural contract — but only
component sourcing actually uses the plural. Today both placeholder contributors return an array of
exactly one draft (`src/features/assembly/assembly.checkout.ts:39-60`, `src/features/fab/fab.checkout.ts:39-60`):
`ref_type` = `assembly_project` / `fab_project`, `ref_id` = the project, `name` = the project name,
`quantity: 20` hardcoded, `unit_amount` = `DUMMY_ASSEMBLY_AMOUNT` / `DUMMY_FAB_AMOUNT`.

**The single line is not an artefact of the placeholder — it is the real shape.** Fab and assembly
quote one project as one job, so when §13.0 H replaces the placeholder, what changes is the
quantity (real boards instead of 20) and the amount (the accepted quote instead of the dummy). The
array stays length one. The plural contract stays as it is: component sourcing needs it, and a
contributor that one day bills a job plus its tooling should not need a signature change.

**So, per service:**

| Service | Lines emitted | Goods lines |
|---|---|---|
| Component sourcing | One per accepted MPN offer — **N** | **N** — the only service where goods lines are plural |
| Fabrication | **1** | 1 (bare boards) |
| Assembly | **1** | 1 (assembled boards) |
| Box build | **1** — the accepted offer's total on a single finished-unit line, `quantity = totalUnits`; the eight priced categories live in the quote and reach the order only as `metadata` | **1** (finished units) |

So the rule is simply: **one line, and it is the goods line** — for every service but component
sourcing, whose lines are plural because its MPNs are. A shipment's `shipment_items` therefore has
exactly **one row** for fab, assembly and box build — 80,000 of 1,000,000 units — and never one row
per quote category.

**Settled by the implementation, not by this doc.** `boxbuild.checkout.ts` (on `main`) takes the
accepted offer's total, divides it by `total_units` for `unit_amount`, and carries the category
breakdown in `metadata`. There is therefore no second line to price and no double-counting to
avoid — the question of what a "ninth line" would cost never arises, because there is no ninth
line. What the tax invoice shows per category is an invoice-shape question (D1, Phase 5); dispatch
is unaffected, since allocation only reads `quantity`.

### D19 — The five shipment transitions are ONE endpoint, not five. **Decided.**

`POST /orders/{orderId}/shipments/{shipmentId}/transition` with a discriminated body:
`action` ∈ `ready` · `dispatch` · `deliver` · `return` · `cancel`.

§12.1 originally committed to one action path per transition, following PO/PI (`/po-response`,
`/pi`). **That is reversed here**, for a reason that only became clear once `allowedActions`
existed: the server already names the actions. When a response says `allowedActions: ["dispatch"]`,
the natural call is for the client to echo that name back — five bespoke paths make the client map
names to URLs, which is the state machine leaking out of the server again.

**What it does not change.** Each action keeps its own required body (`ready` needs `packages`;
`dispatch` needs carrier, AWB and the §7.1 coverage gate; `deliver` takes a proof of delivery;
`return` and `cancel` take a reason) and its own failure modes. Those live in a Zod discriminated
union rather than in five schemas — the same validation, in one place.

**The cost, stated honestly:** the generated docs show one endpoint with a `oneOf` body instead of
five self-describing ones. That is a real loss of readability, accepted because the alternative
pushes the action vocabulary into the client.

**C7 (receive) stays its own endpoint.** It is on the customer tree, its body is per-line inspection
quantities, and it posts to inventory — it shares neither a caller nor a body shape with these five,
so folding it in would be symmetry for its own sake.

**Built**, at `POST /orders/{orderId}/shipments/{shipmentId}/transition`. Three things worth
recording from the build:

1. **The state machine became DATA, not a switch.** `SHIPMENT_TRANSITIONS` names which statuses each
   action may be applied from, and both readers use it: the endpoint validates against it, and
   `allowedActions` is *derived* from it. Previously the ladder was written out twice — once in the
   action list, once in the endpoint — which is precisely how a response comes to advertise a button
   the server refuses. The advertised vocabulary and the accepted vocabulary are now the same table
   by construction, which is the whole reason for sending actions from the server at all.
2. **`E_WAY_BILL_REQUIRED` is not enforced.** §12.8 open point #4 — threshold as platform config or
   per vendor — is still open, and no config carries a threshold. The bill is recorded when sent and
   never demanded; inventing a number would block real dispatches at a figure nobody agreed. It
   returns when #4 is settled.
3. **V11's `receivedByName` has no column**, and `proofOfDeliveryDocumentId` is deferred with D15.
   `shipments.received_by_membership_id` is the CUSTOMER's inspector at C7 — a different person at a
   different step — so the name is carried on the `delivered` event's description, where a timeline
   actually shows it, rather than being dropped or forced into the wrong column.

The two dispatch gates are the hold (§3.3 — refuses dispatch, never planning) and the §7.1 coverage
rule, which computes its **own** replacement-excluding value rather than reusing the published
`dispatchedQty`: that figure deliberately includes replacements, and a replacement is not a second
sale (D9), so reusing it would charge a customer twice for one unit.

### D20 — `fulfilment_status` is derived, never set. **Decided.**

Vendor actions drive it — but as a consequence, not a field anyone types. `dispatch`, `deliver`,
`return` and `cancel` change the shipments; the order's status is then recomputed from them, over
`total = Σ(ordered_quantity − cancelled_quantity)`:

```
received  ≥ total → received        received  > 0 → partially_received
delivered ≥ total → delivered       delivered > 0 → partially_delivered
dispatched ≥ total → dispatched     dispatched > 0 → partially_dispatched
otherwise                          → unfulfilled
```

**`≥`, not `=`.** Once replacements exist, `dispatchedQty` can legitimately exceed the ordered total
(D9) — an equality test would strand such an order one rung below forever.

**Why not let the vendor set it.** The proposal was a vendor action marking the order fulfilled,
"with some check first". That check IS the computation above: it has to be written either way, and
the flag then adds a second source of truth that can disagree with it. When it does, C2 renders
`remainingQty: 200` beside `fulfilmentStatus: received` — which is precisely the contradiction the
single `status` enum had before §3.1 split it. Each axis is derived from its own source:
`payment_status` from `amount_paid`, `fulfilment_status` from the shipments.

**The real need behind the request is short-close**, and it already has an answer (§13.0 J): when
the rest will never ship, `order_items.cancelled_quantity` records the abandoned quantity and
`orders.closed_reason = 'short_closed'` records why. `remainingQty` reaches zero because the
quantity was given up, not because a status was overridden — and the order closes honestly.

### D21 — `shipment_events` IS the audit trail. There is no `audit_log`. **Decided.**

CLAUDE.md §4 and §13 require a consequential mutation to write an `audit_log` row in the same
transaction. **That table does not exist.** It was created in `0000_safe_hobgoblin.sql` and dropped in
`0002_minimal-identity-schema.sql`; nothing in `src/db/schema/` defines it, and the only surviving
references are two prose comments. The rule outlived the table.

What this codebase actually does — `inventory_item_events`, `payment_events`, and now
`shipment_events` — is a **per-domain append-only event table written in the same transaction as the
change**, plus actor-stamp columns on the row itself (`created_by_membership_id` and its four siblings
on `shipments`). That is strictly better than a generic log here: the columns are typed rather than a
`diff jsonb`, and the timeline is already what the customer reads on C5 — so the audit record is a
thing someone looks at, not a write-only row nobody queries.

So V3 writes a `created` event and stamps `created_by_membership_id`; each transition will write its
own. **No `audit_log` row is written, and none should be.** Creating a table someone deliberately
dropped, in order to satisfy a rule that outlived it, would be the wrong direction — CLAUDE.md's
wording is the thing that is out of date, and correcting it is the maintainer's call.

### D22 — Gaps carried forward from the pre-push review. **Open — none block the vendor side.**

An independent review of the twelve-commit branch before it was pushed. It confirmed the two things
that carried the most risk — the §5.7 allocation ceiling is correct and the three writers share one
lock order with no cycle — and found four peripheral defects, which were fixed in the same branch:
`shipTo: {}` wrote an all-null address (every field was optional, and `toStoredAddress({})` returned
a *truthy* object of ten nulls, beating V3's fallback and clearing what V6 refuses to clear);
`PACKAGES_REQUIRED` was defeated by `{}` for the same truthiness reason; `INVALID_SHIPMENT_TRANSITION`
shipped without its documented `details: { from, to }`; and the transition patch was typed
`Record<string, unknown>`, which silently disabled Drizzle's column checking in the one file that
writes seven status and timestamp columns.

**What was NOT fixed, and why.** Each of these needs a decision rather than an edit.

**1. `coverageShortfall` is not the gate's shortfall for the consignment you are looking at.**
`getShipment` derives it from `dispatchedQty` — consignments already `dispatched`/`delivered`/
`received` — while the §7.1 gate compares against *already dispatched **plus this one***. So under
`before_dispatch` a `ready_to_dispatch` consignment can report `coverageShortfall: 0` and offer
`dispatch` in `allowedActions`, and the server then refuses it with `SHIPMENT_NOT_COVERED`. That is
the exact failure the server-sent action list exists to prevent, and `shipmentDetailSchema` claims
this field is "the GATE's shortfall, not raw arithmetic". **Inert today** — D3 makes `on_delivery`
the default and nothing sets `before_dispatch` — which is why it was recorded rather than rushed.
The fix is for the read and the gate to call one shared function, the same argument that produced
`LIVE_ALLOCATION_FILTER`. It should land with, or before, the first `before_dispatch` order.

**2. The published `dispatchedValue` includes replacements; the gate excludes them.** Deliberate on
the gate's side (D9 — a replacement is not a second sale), but it means the two figures diverge the
moment anything is re-shipped. Inert until T12b writes the first `replacement_of_shipment_item_id`.

**3. The customer action list advertises `receive` and `report_issue` before C7 and C8 exist.**
`vendorActions` is rigorous about never naming an unbuilt action; `customerActions` is not. Either
gate them the way the vendor list is gated, or accept that the customer column is a forward
declaration — but the two sides should not follow different rules. Resolves itself when C7/C8 land,
which is the next work.

**4. The coverage gate compares tax-exclusive goods against tax-inclusive money.** It sums
`quantity × unit_amount` (frozen, pre-discount, pre-tax) and compares to `amount_paid`, which is
money received against a tax-inclusive `total_amount`. §7.1.3 defines the figure exactly that way,
so the code follows the contract — but §7.1.4's stated intent, "pay 25%, ship 25%", is not what the
formula delivers: at 18% GST, paying 30% releases roughly 35% of the goods by taxable value, and the
vendor carries the gap. `order_items.taxable_amount` / `line_total` are available if the other basis
is wanted. **This is a commercial decision, not a bug** — worth settling with finance alongside D6.

**5. Smaller, all defensive rather than live.** The dispatch gates read `order?.heldAt` and
`order?.releaseRule`, so a missing order row would fail *open* — unreachable behind a RESTRICT FK
and a prior inner join, but the wrong default for a gate (`createShipment` fails closed on the same
input). The transition path never re-checks the order's lifecycle, so a consignment on a `cancelled`
order could still be dispatched — no endpoint cancels an order yet. `occurredAt` is caller-supplied
and unbounded, so a future-dated dispatch pins that consignment's `lastEvent` until the date passes;
backdating is the documented purpose, so only the future direction is suspect. And shipment-number
allocation holds one platform-global `number_sequences` row per financial year to COMMIT, which
serializes concurrent creates across every org — correct and gap-free, but a throughput ceiling.

**Also worth knowing:** nothing writes `shipments.status = 'received'` until C7, so the `received`
and `partially_received` rungs of D20, the `received` count on C1/V1, and every `acceptedQty` /
`rejectedQty` aggregate are permanently zero for now. That is expected, not a fault — but a
dashboard built today will show zeros in those columns.

### D17 — A shipment may go to another state; order tax stays frozen. **Decided, with a known risk.**

`ship_to` may name any address, including one in a different state from the order's
`place_of_supply`. Tax is **not** recomputed per consignment in v1: the order's frozen tax stands,
and dispatch is never refused on an address.

**The risk, stated plainly.** Under GST the place of supply follows where the goods are delivered.
An interstate consignment against an intrastate order should be IGST where the order froze
CGST+SGST (and the reverse). v1 will therefore produce a tax treatment that does not match the
movement, on any order whose shipments cross a state line. That is accepted deliberately for now —
it is not an oversight, and it is not a rounding error: it is the wrong tax head on a real invoice.

**Why it is survivable today.** Nothing issues a tax invoice yet — invoices are Phase 5 (D1), and
until one exists the frozen tax is an internal number, not a filed document. The exposure begins
the day invoices go live, not the day this ships.

**The trigger for revisiting: before the first tax invoice is issued (D1, Phase 5).** At that point
the choice returns, and it is the same one: refuse a cross-state `ship_to`, or re-tax per shipment.
Re-taxing is the correct answer and needs `shipments.place_of_supply` plus per-consignment tax
components on the invoice — which is why it belongs with the invoice work rather than ahead of it.

**Not blocked by this:** the ship-to snapshot itself (§5.2) is already per shipment, so the address
that determines the place of supply is recorded on every consignment from day one. Nothing has to
be reconstructed later.

### D18 — Any buyer member may receive, and accepted stock always posts to inventory. **Decided.**

**Who:** any member of the customer org may call C7. No role gate — it matches every other action
in the flow, and the platform has no precedent for restricting one. The membership is recorded on
`received_by_membership_id`, so who did it is answerable without making it a permission question.

**Inventory:** accepted quantity **always** writes a `stock_received` row to
`inventory_item_events`. The proposed `addToInventory` flag is dropped from C7: a flag whose default
is "yes" and whose only effect is to silently stop tracking stock is a way to lose inventory by
omission. This is the automatic-arrival path `inventory_item_events` already reserves — a null
member for system entries, an open `event_type`, and `{ shipmentId, shipmentItemId, orderId }` in
`details` for provenance.

**Accepted, not received.** What posts is `accepted_qty`, never `received_qty`: units that arrived
but failed incoming QC are the vendor's problem (D9) and must not appear as usable stock.

### D16 — `order_items.shippable` is not added. **Decided: defer.**

The column D12 proposed as the goods/money separator is dropped from this migration set, and no
contributor sets it.

**Why it stopped earning its place.** D12 assumed box build would emit nine lines — eight priced
categories plus a finished-unit line — so something had to say which of them ships. Main's
`boxbuild.checkout.ts` emits one line, with the categories folded into `metadata`. Every service
now emits exactly one goods line (D14), and component sourcing emits N, all of them goods. **Every
order line in v1 is therefore goods**, and the flag would be a column that is always true — a
distinction the schema claims to track while tracking nothing.

**What it would still have guarded:** the fab and assembly placeholder lines (`quantity: 20`, a
dummy amount), which a shipment should never allocate against. That risk is real but not yet
reachable — neither service can ship in parts until §13.0 H gives it a real line, and dispatch is
not opened for them before that.

**When to revisit.** The first order line that is billed but never dispatched — freight, tooling, a
testing fee — or fab/assembly going live while still on placeholders. It is then a `NOT NULL
DEFAULT false` boolean plus a backfill: a small migration, and a much smaller cost than a column
nothing reads teaching everyone to ignore it.

### D15 — `shipment_documents` is deferred to the next phase. **Decided.**

The table, the `shipment_document_kind` enum and `SHIPMENT_DOCUMENT_KINDS` are removed from this
migration set. V14 and V15 are not built in v1.

**Nothing in v1 depends on it.** The one legally required field is already a plain column on
`shipments` (`e_way_bill_number` / `e_way_bill_valid_until`); the tax invoice is Phase 5 (D1); and
proof of delivery arrives with tracking in Phase 3b. Create → ready → dispatch → deliver → receive
works without a single attached file.

**Files still reach the customer**, as ordinary project document shares (docs/26) — visible, just
not pinned to a consignment. That is the whole of what is lost, and it is what vendors do today.

**Deferring is cheap, and that is the argument.** The table is purely additive: a join table plus
two endpoints, with no change to any column in this migration set and no backfill. Shipping a
table nothing writes to would mean migrating a dead relation and maintaining an enum against no
rows. When the next phase needs it, it lands whole — along with the two rules D15 leaves recorded
rather than unbuilt:

- **Who may attach.** The vendor (V14) for the paperwork it owns — packing list, e-way bill, CoC,
  test report, and later the tax invoice. The customer only at inspection (C7), for rejection
  evidence, as `other`. The platform for a generated invoice or a POD pulled off a carrier feed.
  A carrier never writes to the table directly.
- **Attaching is not sharing.** The file stays a `documents` row owned by the uploader's org;
  V14 writes the `shipment_documents` link **and** a `document_shares` row to the buyer's project
  in the same transaction. Two rows because they answer different questions — which consignment
  the file belongs to, and who may see it. Revoking the share hides the file without breaking the
  link.
- **`document_id` should be `ON DELETE RESTRICT`**, not `CASCADE`, for the same reason the
  replacement pointer is (§5.7): deleting a file must not silently detach the e-way bill or tax
  invoice from a dispatched consignment.

---

## 10. Out of scope for v1

- ~~Carrier API integration and tracking webhooks~~ — **now in scope** as full shipment
  tracking: vendor-entered events first, then carrier webhooks and polling (docs/29 §12.6, D8).
- Returns and RMA beyond recording rejected quantity.
- Consolidation and platform-operated logistics (D4).
- Amending an order after the PO (quantity or price changes).
- Platform-side read views across all vendors' shipments.

---

## 11. Build checklist

### Phase 1 — schema

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 1   | `shipments`, `shipment_items`, `shipment_events` (`shipment_documents` is D15, next phase)   | ☑   |
| 2   | `orders` status split, with the §3.1 backfill in the same migration                          | ☑   |
| 3   | `order_items.cancelled_quantity`; `orders.release_rule`, `closed_reason`, hold columns        | ☑   |
| 4   | `number_sequences` kind `shipment`                                                           | ☑   |
| 5   | Review generated SQL; confirm the backfill before applying — **applied as 0081**             | ☑   |

### Phase 2 — vendor dispatch

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 6   | Create a shipment and allocate quantity, under the §5.7 lock (V3) — lock proven concurrent   | ☑   |
| 7   | Transitions — ONE endpoint, `action` ∈ `ready`·`dispatch`·`deliver`·`return`·`cancel` (D19)   | ☑   |
| 8   | Recompute `fulfilment_status` in every transition's transaction (D20, using `≥`)             | ☑   |
| 9   | ~~Shipment documents through `documents` + `document_shares`~~ — **deferred (D15)**           | —   |

### Phase 3 — customer

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 10  | Shipment list and timeline, reached through the order (C1, C2, C5) — no flat per-project list, C3/C4/C6 dropped | ☑   |
| 11  | Receive and inspect: accepted / rejected quantity                                            | ☐   |

### Phase 3b — full tracking (docs/29 §12.6, D8)

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 11a | `shipments.tracking_status`, `last_tracked_at`; `shipment_events.external_event_id` + unique | ☐   |
| 11b | Vendor tracking events (V10) and tracking correction (V9) — the customer reads the timeline from C5 | ☐   |
| 11c | Carrier webhook with HMAC verification, status normaliser, idempotent event insert           | ☐   |
| 11d | Polling worker for dispatched shipments on providers without webhooks; manual refresh (V16)  | ☐   |

### Phase 4 — payments

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 12  | Derived value figures per order: dispatched · delivered · accepted — published by C2/V2 and used by the coverage gate; `accepted` waits on C7 | ◐   |
| 13  | Coverage gate on dispatch under `before_dispatch` (§7.1) — computes its own replacement-excluding value | ☑   |
| 14  | ~~Relaxed sequencing~~ — not needed (D11); the schedule is untouched                         | ☑   |
| 15  | Settlement writes `payment_status` ☑ (§8); closing the order when paid **and received** ☐     | ◐   |

### Phase 5 — invoicing and short-close (after D5, D6)

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 16  | Re-enable `invoices` / `invoice_items` with `shipment_id`; one tax invoice per shipment      | ☐   |
| 17  | Short-close a line; cancel its unshipped balance                                             | ☐   |
| 18  | Refunds and credit notes                                                                     | ☐   |

Every endpoint in phases 2–5 is registered in its feature's `*.docs.ts` in the same change
(CLAUDE.md §14).

---

## 12. API surface — moved to docs/29

**Moved to `docs/29-oms-api-surface.md`.** The endpoints, their request and response shapes and
the worked examples — V1–V16 (vendor), C1–C8 (customer), tracking ingestion, the action matrix
and the open points — now live there.

**Section numbering is unchanged.** `§12.1`–`§12.8` mean exactly what they always did; they are
simply in the other file. Every reference in this document and in the schema comments still
resolves.

Kept here: the plan (§1–§11), the decisions (D1–D21) and the build checklist (§13).

## 13. Build checklist — what changes, task by task

Expands §5.5 and §11 with what each existing table holds **today** versus what it gains, and an
ordered task list. Originally verified against the schema on `main` at `4612818`; the schema has
since moved to migration **0081**, which is what the "done" markers below reflect.

### 13.0 Open questions (the schema work is complete)

| # | Question | Blocks |
|---|---|---|
| A | ~~Release rule default~~ — **Decided (D3): `on_delivery`.** Frozen per order at checkout; the §7.1 coverage gate ships with T9 but always passes under it. `before_dispatch` waits for a commercial term the vendor profile does not yet carry | — |
| B | Tracking source (D8): vendor-entered only in v1, or an aggregator from the start | T14, T15 |
| C | ~~When a shipment installment is carved~~ — **Decided (D11): never.** A shipment creates no installment | — |
| D | ~~Checkout split~~ — **Decided: the customer's own split stands** (docs/12 #8 holds, D11) | — |
| E | ~~`ship_to` in another state~~ — **Decided (D17): allow it, order tax stays frozen.** The place of supply is knowingly not recomputed in v1; the risk and the trigger for revisiting are in D17 | — |
| F | ~~Does a `closed` order free the slot~~ — **Decided (D10): no.** One live order per vendor per project, as PO/PI; the index predicate is untouched | — |
| G | ~~Who may receive~~ — **Decided (D18): any member of the buyer org, and accepted quantity always posts to inventory** | — |
| H | **Narrowed to fab and assembly.** Both still emit a placeholder line (`quantity: 20`, `unit: 'NoS'`, a dummy amount), so neither can ship in parts until the line carries real boards. With no `shippable` flag (D16), nothing in the schema stops a shipment being allocated against that placeholder — dispatch simply is not opened for those two services until their lines are real. **Box build is done** — its checkout landed on `main` with `quantity = total_units` and a real amount (D12, D14). The array stays length one in every case | after v1 |
| I | ~~Closing on inspection or delivery~~ — **Decided: inspection.** The fulfilment axis gains `partially_received` and `received` | — |
| J | ~~`closed_reason` and hold columns~~ — **Decided: add both** — `closed_reason` (`completed · short_closed · superseded`), `held_at`, `hold_reason` | — |

### 13.1 Existing tables — before → change

> The "today" column below describes the schema **before migration 0081**. Every change in the
> "What changes" column has since been applied; the table is kept as the record of what moved and
> why, not as a description of the current schema.

`orders` **already carries the vendor**: `seller_org_id` (the seller of record, `RESTRICT`) beside
`org_id` (the buyer, `CASCADE`). No new party column is needed anywhere.

| Table | What it holds today | What changes | Why |
|---|---|---|---|
| `orders` | `org_id` (buyer), `project_id` (restrict), **`seller_org_id` (vendor, restrict)**, `order_number`, `status` (`draft · awaiting_payment · partially_paid · paid · fulfilled · cancelled · expired`), currency, `subtotal/discount/tax/rounding/total_amount`, `amount_paid`, `place_of_supply`, seller/buyer tax ids, `billing_snapshot`, `shipping_snapshot`, `expires_at`, indexes on org and project, partial unique `(project_id, seller_org_id)` where status not in (`cancelled`,`expired`) | **Split the status axis** — `status` becomes lifecycle (`draft · open · closed · cancelled · expired`); **add** `payment_status` (`unpaid · partially_paid · paid`) and `fulfilment_status` (`unfulfilled · partially_dispatched · dispatched · partially_delivered · delivered · partially_received · received`); **add** `release_rule`, `closed_reason`, `held_at`, `hold_reason`; backfill per §3.1; the partial unique index keeps today's predicate — `closed` still holds the slot (D10) | One enum cannot say "fully paid, half shipped" |
| `order_items` | `order_id` (cascade), `installment_id` (nullable, never set), `service_type`, `ref_type`/`ref_id`, `name`, `quantity`, `unit`, `unit_amount`, `gross/discount/taxable/tax/line_total`, `tax_components`, `metadata`, index on order | **Add** `cancelled_quantity` (int, default 0) for short-close; **add** `unique (id, order_id)` so `shipment_items` can point a composite FK at it | Shipped quantity is derived from allocations; a line must not be allocated from another order |
| `order_installments` | `order_id` (cascade), `sequence`, `label`, `kind` (`financial · milestone` — only `financial` used), `amount`, `status`, `due_date`, `settled_payment_id`, unique `(order_id, sequence)` | **No change** (D11) — the customer's own split stands, and sequential payment with it | Money and goods are two schedules joined by value, not by a row link (§7.1) |
| `number_sequences` | Global `(kind, series)` counters with `prefix`, `next_value`; kinds `order`, `receipt` (invoice / proforma / credit_note commented). Numbers read `ORD/2026-27/0045` | **Add** enum value `shipment`; series = financial year, prefix `SHP/<series>/` | Shipment numbers allocated like order numbers, in the shipment's own transaction |
| `documents`, `document_shares` | Library plus `(document, project, audience org)` shares — built and live since `0076`–`0078` | **No change.** Shipment files are ordinary documents, shared to the counterparty. The `shipment_documents` index that pins one to a consignment is next phase (D15) | One file store, already solved (docs/26) |
| `inventory_items`, `inventory_item_events` | Per-org stock; events carry an open `event_type`, `details` jsonb, and a null member for system entries | **No change.** Receiving writes `stock_received` with `{ shipmentId, shipmentItemId, orderId }` in `details` | The automatic-arrival path the inventory schema explicitly reserved |
| `payments`, `payment_events`, `receipts` | Live and unchanged by this plan | **No schema change.** Settlement writes `payment_status` instead of `status`. **Sequencing does NOT relax** — D11 keeps `INSTALLMENT_OUT_OF_ORDER` exactly as it was, because nothing is carved per shipment (§11 item 14) | The status split moves where a capture lands |
| `invoices`, `invoice_items`, `credit_notes`, `refunds` | Commented out as PHASE 2 | **Phase 5 only:** re-enable with `shipment_id` and a partial unique "one live `tax_invoice` per shipment" | One tax invoice per shipment (D1) |
| `po_pi_agreements`, `projects`, `rfq_recipients` | — | **No change.** A shipment hangs off the order, not the RFQ | Fulfilment must survive a revoked relationship |

### 13.2 New tables

| Table | Shape | Notes |
|---|---|---|
| `shipments` | §5.2, plus `tracking_status` and `last_tracked_at` from docs/29 §12.6 | `order_id` RESTRICT; denormalised `project_id`, `org_id`, `seller_org_id` with a composite FK back to `orders`; `ship_from`/`ship_to` snapshots; carrier, AWB, e-way bill, packages; one timestamp and actor per transition |
| `shipment_items` | §5.3 | Unique `(shipment_id, order_item_id)`; composite FK `(order_item_id, order_id)`; `quantity > 0`; shipped MPN and traceability; inspection quantities |
| `shipment_events` | §5.4, plus `external_event_id` | Append-only; unique `(shipment_id, source, external_event_id)` makes carrier webhooks and polling idempotent — the `dedupe_key` idea `payment_events` already uses |
| ~~`shipment_documents`~~ | `(shipment_id, document_id, kind)` | **Next phase (D15).** Not in the first migration. When it lands: unique per pair, and the share to the counterparty is a `document_shares` row written in the same transaction |

### 13.3 Enums

| Enum | Action |
|---|---|
| `order_status` | **Rebuilt**, not extended. Postgres has no `DROP VALUE`, so one migration moves the column to `text`, maps the money values to `open`, drops and recreates the type as `draft · open · closed · cancelled · expired`, and casts back. Add/backfill/remove is then atomic, and no dead value survives for code to have to remember |
| `order_payment_status`, `order_fulfilment_status` | New |
| `shipment_status`, `shipment_tracking_status`, `shipment_event_source`, `shipment_item_resolution`, `order_release_rule`, `order_closed_reason` | New |
| ~~`shipment_document_kind`~~ | **Next phase (D15)** — created with the `shipment_documents` table, not before |
| `number_sequence_kind` | `ALTER TYPE … ADD VALUE 'shipment'` — a value cannot be used in the transaction that adds it, so no backfill may reference it in the same migration |

### 13.4 Task list

One task at a time; each lands as its own commit with its Swagger entry (CLAUDE.md §14).

| # | Task | Done when |
|---|---|---|
| T1 | Settle §13.0 A–G (H can wait) | **Done** — A–G plus I and J are all recorded as decisions; B and H remain open |
| T2 | Migration: new enums + `orders` split columns + §3.1 backfill + index swap | Generated SQL reviewed; backfill verified on a rolled-back copy; **not applied** |
| T3 | Migration: `order_items.cancelled_quantity` + `unique (id, order_id)`; `number_sequences` kind `shipment` | Same, in the same migration set as T2. `order_installments` is untouched (D11); no `shippable` column and so no backfill for it (D16) |
| T4 | Migration: `shipments`, `shipment_items`, `shipment_events` | Same; the three tables reviewed against §13.2. `shipment_documents` is deliberately not here (D15) |
| T5 | Read paths, **customer side first**: C1, C2, C5 — then the vendor equivalents V1, V2, V4, V5. C3, C4 and C6 were dropped along the way (docs/29): the customer reaches a consignment only through its order, so the flat lists and the separate timeline poll had nothing left to do. The derived per-line quantities are one repository shared by both sides, so the vendor half is mostly a different org scope and a different `allowedActions` | **Done** for C1, C2, C5 — verified against the live database |
| T6 | Create a shipment with allocation under the §5.7 lock (V3) | Over-allocation refused; two concurrent creates cannot over-allocate |
| T7 | **Done.** Edit (V6) plus the `ready` and `cancel` actions of the transition endpoint (D19) | Allocation released on cancel; docs/29 §12.7 matrix enforced — and now *derived* from the same state table |
| T8 | Derived value figures (dispatched · delivered · accepted) and the coverage gate (§7.1) | Under `before_dispatch`, dispatch is refused while `amount_paid` does not cover the dispatched value; the installment schedule is never written to |
| T9 | **Done.** The `dispatch` action (D19) with the coverage gate | `SHIPMENT_NOT_COVERED` when paid value is behind dispatched value under `before_dispatch`; carrier and AWB required; a held order refused. **No e-way bill rule** — the threshold is unsettled (§13.0/#4), so the bill is recorded when sent, never demanded |
| T10 | Deliver and return (V11, V12); recompute `fulfilment_status` in every transition | Order reaches `dispatched` / `partially_delivered` correctly |
| T11 | ~~Shipment documents (V14, V15) with the share to the counterparty~~ — **deferred (D15)** | Not built in v1; vendor paperwork reaches the buyer as an ordinary project document meanwhile |
| T12 | Receive and inspect (C7), including the inventory posting (T1-G) | Accepted stock appears in the buyer's inventory with the shipment in `details`; rejected quantity never does |
| T12b | Replacement shipments (D9): `replacement_of_shipment_item_id`, excluded from the §5.7 ceiling, plus the resolution state on the rejected line | A rejected 2,000 units can be re-shipped and received; the order closes only once every rejection reads `replaced`, `written_off` or `pending_credit` |
| T13 | Customer shipment read (C5, **done**) and issue reporting (C8) | A consignment is reached through its order — C2 nests the list, C5 opens one. There is no flat shipments endpoint and no separate timeline poll (C3, C4, C6 dropped) |
| T14 | Tracking events by hand (V10) and tracking correction (V9) | `tracking_status` follows the newest scan, never an older one; the customer sees it through C5 |
| T15 | Carrier ingestion (D8): webhook + normaliser + polling worker + refresh (V16) | A replayed webhook inserts nothing twice; a `delivered` scan closes the shipment |
| T16 | Settlement writes `payment_status`; the order closes when paid and delivered | An order that is fully paid and fully received reads `closed` |
| T17 | Short-close a line and cancel its unshipped balance (Phase 5, D5) | `cancelled_quantity` set; the unpaid installments covering it cancelled |
| T18 | Invoices per shipment, refunds, credit notes (Phase 5, D1, D5, D6) | One live tax invoice per shipment |

**Migration timing — superseded.** This paragraph advised keeping the old column until every reader
moved. That is not what happened: §13.3's type rebuild casts the column to `text` and back **in
place**, so there is no old column to keep, and 0081 applied the whole change in one migration. Kept
for the reasoning only. T2–T4 drop nothing, so they are safe to apply before their code ships — unlike
`0078`. The one exception is the `orders.status` swap: keep the old column until every reader moves,
then drop it in a later migration, applied at merge.
