# 28 — Order management & dispatch (OMS)

**Status:** plan, not implemented. No code written. For review before any schema work.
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
| 9   | Fulfilment handler                              | `createCsFulfilmentHandler` — commented out as PHASE 2                  | stub         |
| 10  | Tax invoice, refunds, credit notes              | `invoices`, `invoice_items`, `credit_notes`, `refunds` — commented out  | stub         |
| 11  | Dispatch, delivery, receiving                   | —                                                                       | **nothing**  |

### 1.1 Three facts that shape this plan

- **No order ever reaches `fulfilled`.** The value exists in `ORDER_STATUSES`, but the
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
| `fulfilment_status` | `unfulfilled` · `partially_dispatched` · `dispatched` · `partially_delivered` · `delivered` | goods     |

`closed` means paid **and** delivered, or short-closed (§5.5).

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

Keeping `cancelled` and `expired` on `status` means `uq_active_order_per_project_seller`,
whose predicate is `status not in ('cancelled', 'expired')`, keeps working unchanged.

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
| 2 | The customer pauses the programme for a design change | **A hold, not a lifecycle value.** A held order is still open and must resume. Recommended: `held_at` + `hold_reason` on `orders`, which the dispatch and payment gates check |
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
| `in_transit` on the order | Belongs to the shipment's `trackingStatus` (§12.3); an order with 12 shipments is in several transit states at once |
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
      │     ├─< shipment_documents >── documents (+ document_shares)  NEW link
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
| actor membership per transition                                     | Same pattern as `po_pi_agreements`; `ON DELETE SET NULL`.                                     |

**`ship_to` is a snapshot per shipment**, defaulting from `orders.shipping_snapshot`. Large
buyers split deliveries across sites, and for assembly the components go to the assembler,
not the customer. A different state of delivery can also change the place of supply on that
shipment's invoice.

### 5.3 `shipment_items` — quantity allocation

| Field                                                         | Purpose                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `shipment_id`, `order_item_id`                                | Unique together: a line appears once per shipment.                                          |
| `quantity`                                                    | How many of that line go in this consignment. `> 0`.                                        |
| `shipped_mpn`, `manufacturer`                                 | What actually shipped — an approved alternate may differ from what was ordered (`cs_projects.alternate`). |
| `date_code`, `lot_number`, `country_of_origin`, `packaging`   | Component traceability.                                                                     |
| `received_qty`, `accepted_qty`, `rejected_qty`, `rejection_reason` | Filled at inspection (§6).                                                           |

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

### 5.6 Documents

Packing list, e-way bill, certificate of conformance, test reports and the invoice PDF are
ordinary `documents` rows, placed on the project for the customer through `document_shares`
(`docs/26`). `shipment_documents (shipment_id, document_id, kind)` records which shipment each
belongs to. No new file store.

### 5.7 The invariant that must not race

```
Σ shipment_items.quantity  (over non-cancelled shipments)  +  order_items.cancelled_quantity
  ≤  order_items.quantity
```

It spans rows, so it cannot be a `CHECK` constraint. Two members of the vendor org creating
shipments at the same moment would both pass a read-then-write check and over-allocate. The
shipment transaction must lock the affected `order_items` rows `FOR UPDATE` before summing.

**Replacements are the one exception** (D9). Units re-shipped against a rejected quantity carry
`shipment_items.replacement_of_shipment_item_id` and are left out of the sum — the ordered quantity
was already allocated by the consignment that was rejected, and counting them twice would make
re-shipping impossible.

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
| → `dispatched`                 | vendor               | Carrier and tracking present; under `before_dispatch`, `amount_paid` must cover the dispatched value including this shipment (§7.1). |
| → `delivered`                  | vendor (later: carrier webhook) | —                                                                          |
| → `received`                   | customer             | Every item has `accepted_qty + rejected_qty = received_qty`.                          |
| → `cancelled`                  | vendor               | Only before dispatch. Releases its allocation.                                        |

`orders.fulfilment_status` is recomputed in the same transaction as every transition.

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
| `payment.settlement.rules.ts`            | `CaptureDecision.orderStatus` becomes `payment_status`; `status` is no longer touched by a capture.      |
| `payment.checkout.service.ts`            | The payability check (`ORDER_NOT_PAYABLE`) reads `payment_status` and lifecycle `status` instead of the combined enum. Sequencing is unchanged (D11). |
| Order responses and filters              | Anything exposing or filtering on `orders.status` gains the two new fields; frontend contract change.    |
| `uq_active_order_per_project_seller`     | Unaffected (§3.1).                                                                                        |
| Checkout payload `installments`          | Unchanged; the cap stays where it is.                                                                     |
| `docs/12` §13 decision #3                | Superseded by D1.                                                                                          |
| Fulfilment handler (PHASE 2 stub)        | Replaced by shipments. The "fulfil on payment" idea does not fit goods that ship over weeks.              |

---

## 9. Decisions

### D1 — One tax invoice per shipment. **Recommended as required.**

For goods, the tax invoice follows removal of goods, so an order that ships twice is invoiced
twice. `docs/12` decided one tax invoice per order; that holds only for single-shipment orders
and is superseded here.

### D2 — Split `orders.status` into lifecycle, payment and fulfilment. **Recommended.**

A single enum cannot represent a partially shipped, partially paid order (§3.1).

### D3 — Default release rule. **Open.**

Pay before dispatch, or after delivery? And is it per vendor (from `commercialTerms`),
per order, or platform-wide? Before-dispatch protects vendors and suits new buyers;
after-delivery suits established ones.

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
surface in §12 does not change: provider statuses are normalised onto one `TrackingStatus`
vocabulary (§12.3), arrive through a webhook or a polling worker (§12.6), and land as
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

---

## 10. Out of scope for v1

- ~~Carrier API integration and tracking webhooks~~ — **now in scope** as full shipment
  tracking: vendor-entered events first, then carrier webhooks and polling (§12.6, D8).
- Returns and RMA beyond recording rejected quantity.
- Consolidation and platform-operated logistics (D4).
- Amending an order after the PO (quantity or price changes).
- Platform-side read views across all vendors' shipments.

---

## 11. Build checklist

### Phase 1 — schema

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 1   | `shipments`, `shipment_items`, `shipment_events`, `shipment_documents`                       | ☐   |
| 2   | `orders` status split, with the §3.1 backfill in the same migration                          | ☐   |
| 3   | `order_items.cancelled_quantity`; `orders.release_rule`, `closed_reason`, hold columns        | ☐   |
| 4   | `number_sequences` kind `shipment`                                                           | ☐   |
| 5   | Review generated SQL; confirm the backfill before applying                                  | ☐   |

### Phase 2 — vendor dispatch

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 6   | Create a shipment and allocate quantity, under the §5.7 lock                                 | ☐   |
| 7   | Transitions: ready → dispatched → delivered, cancel before dispatch                          | ☐   |
| 8   | Recompute `fulfilment_status` in every transition's transaction                              | ☐   |
| 9   | Shipment documents through `documents` + `document_shares`                                   | ☐   |

### Phase 3 — customer

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 10  | Shipment list and timeline per order and per project                                         | ☐   |
| 11  | Receive and inspect: accepted / rejected quantity                                            | ☐   |

### Phase 3b — full tracking (§12.6, D8)

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 11a | `shipments.tracking_status`, `last_tracked_at`; `shipment_events.external_event_id` + unique | ☐   |
| 11b | Vendor tracking events (V10) and tracking correction (V9); customer timeline (C6)            | ☐   |
| 11c | Carrier webhook with HMAC verification, status normaliser, idempotent event insert           | ☐   |
| 11d | Polling worker for dispatched shipments on providers without webhooks; manual refresh (V16)  | ☐   |

### Phase 4 — payments

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 12  | Derived value figures per order: dispatched · delivered · accepted                           | ☐   |
| 13  | Coverage gate on dispatch under `before_dispatch` (§7.1)                                     | ☐   |
| 14  | ~~Relaxed sequencing~~ — not needed (D11); the schedule is untouched                         | ☑   |
| 15  | Settlement writes `payment_status`; close the order when paid and received                   | ☐   |

### Phase 5 — invoicing and short-close (after D5, D6)

| #   | Step                                                                                         | ☐   |
| --- | -------------------------------------------------------------------------------------------- | --- |
| 16  | Re-enable `invoices` / `invoice_items` with `shipment_id`; one tax invoice per shipment      | ☐   |
| 17  | Short-close a line; cancel its unshipped balance                                             | ☐   |
| 18  | Refunds and credit notes                                                                     | ☐   |

Every endpoint in phases 2–5 is registered in its feature's `*.docs.ts` in the same change
(CLAUDE.md §14).

---

## 12. API surface — the flow before implementation

**Status:** design only. Nothing below exists. Shapes may change during Phase 1 schema work;
this section is what the frontend and backend agree on first.

### 12.1 Conventions

| Topic | Rule |
|---|---|
| Base paths | Vendor `/api/v1/vendor/orgs/{orgId}` — `{orgId}` is the **seller** (`orders.seller_org_id`). Customer `/api/v1/customer/orgs/{orgId}` — `{orgId}` is the **buyer** (`orders.org_id`). A shipment is reachable only by those two orgs. |
| Order reads are new | Today the only order view is `GET /customer/orgs/{orgId}/payments/project/{projectId}` (per-vendor order summaries + receipts). Vendors have no order read at all. |
| Transitions | One `POST` action path per transition (`/ready`, `/dispatch`, `/deliver`, …), as PO/PI does (`/po-response`, `/pi`). Each has its own body and gate, locks the shipment row, and writes its `shipment_events` row and the recomputed `orders.fulfilment_status` in the same transaction. A wrong-state call is `409 INVALID_SHIPMENT_TRANSITION` with `details: { from, to }`. |
| Two statuses | `status` is the **lifecycle** (§6) — who may act next. `trackingStatus` is the **latest carrier milestone** (§12.3) — where the box is. A `dispatched` shipment moves through `picked_up → in_transit → out_for_delivery` without its lifecycle changing. |
| Money | Integer **paise**, as on `orders` and `order_items`. `currency` alongside. |
| Quantities | Integers, in the order line's `unit`. |
| Time | ISO 8601 UTC strings. |
| Lists | `{ <things>: [...], pagination: { total, limit, offset } }`, `limit` ≤ 100. |
| Errors | The shared envelope `{ error: { message, code, details? }, requestId }`. |
| Allowed actions | Every shipment and order response carries `allowedActions` for the **caller's** side, so the UI renders buttons from the server rather than re-deriving the state machine. |
| Files | Uploaded through the existing upload route, then attached (V14). Downloaded through the existing documents detail route, which the attach shares to the buyer (`document_shares`). |
| Payments | Unchanged (D11). The customer pays their own schedule through the existing `POST /customer/orgs/{orgId}/payments/installments/{installmentId}/pay` + `/verify`; a shipment never creates an installment. Under `before_dispatch`, dispatch is gated by paid value covering dispatched value (§7.1). |

### 12.2 End-to-end flow

| # | Who | Call | What it leaves behind |
|---|---|---|---|
| 1 | Vendor | `GET /orders?fulfilmentStatus=unfulfilled` (V1) | The orders still owing goods |
| 2 | Vendor | `GET /orders/{orderId}` (V2) | `remainingQty` per line — what may still be allocated |
| 3 | Vendor | `POST /orders/{orderId}/shipments` (V3) | Shipment `draft`, quantity allocated under the §5.7 lock. No installment is created (D11) |
| 4 | Vendor | `POST /shipments/{id}/documents` (V14) | Packing list and CoC attached, shared to the buyer |
| 5 | Vendor | `POST /shipments/{id}/ready` (V7) | `ready_to_dispatch`, packages recorded |
| 6 | Customer | `POST /payments/installments/{id}/pay` + `/verify` (existing) | **Only under `before_dispatch`, and only while paid value is behind what is about to go out** — the customer pays the next row of their own schedule |
| 7 | Vendor | `POST /shipments/{id}/dispatch` (V8) | `dispatched`, `trackingStatus: picked_up`, carrier + AWB + e-way bill recorded |
| 8 | Carrier | `POST /webhooks/carriers/{provider}` (§12.6) | Scans arrive as `shipment_events`, `trackingStatus` follows the newest |
| 8b | Vendor | `POST /shipments/{id}/events` (V10) | The same, by hand, when the carrier has no feed |
| 9 | Customer | `GET /shipments/{id}/events` (C6) | The timeline, cheap to poll |
| 10 | Carrier or vendor | `delivered` scan, or `POST /shipments/{id}/deliver` (V11) | `delivered`, proof of delivery attached |
| 11 | Customer | `POST /shipments/{id}/receive` (C7) | `received`, accepted / rejected quantity per line, accepted stock posted to inventory |
| 12 | Customer | `POST /payments/installments/{id}/pay` + `/verify` | The schedule continues on its own dates until the order is fully paid |
| 13 | — | every transition above | `orders.fulfilment_status` recomputed in the same transaction; the order closes once fully paid and delivered |

Back to step 3 while any line still has `remainingQty`; each pass is one more shipment.

### 12.3 Shared response types

```ts
type Money = number; // integer paise

type OrderLifecycle = 'draft' | 'open' | 'closed' | 'cancelled' | 'expired';
type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid';
type FulfilmentStatus =
  | 'unfulfilled' | 'partially_dispatched' | 'dispatched'
  | 'partially_delivered' | 'delivered' | 'partially_received' | 'received';

type ReleaseRule = 'on_delivery' | 'before_dispatch'; // §7.1, frozen on the order at checkout

type ShipmentStatus = // lifecycle, §6
  | 'draft' | 'ready_to_dispatch' | 'dispatched' | 'delivered' | 'received' | 'returned' | 'cancelled';

type TrackingStatus = // latest carrier milestone — what every provider status is normalised onto
  | 'not_dispatched' | 'picked_up' | 'in_transit' | 'out_for_delivery'
  | 'delivery_attempted' | 'delayed' | 'exception' | 'delivered' | 'returned_to_origin';

type ShipmentEventCode =
  | TrackingStatus
  | 'created' | 'updated' | 'ready' | 'dispatched' | 'tracking_updated'
  | 'received' | 'returned' | 'cancelled' | 'issue_reported' | 'note';

type ShipmentDocumentKind =
  | 'packing_list' | 'e_way_bill' | 'tax_invoice' | 'certificate_of_conformance'
  | 'test_report' | 'proof_of_delivery' | 'other';

interface OrgRef { id: string; name: string }
interface ActorRef { membershipId: string; name: string | null }

interface Address { // the same shape as orders.shipping_snapshot
  name: string; company: string | null; line1: string; line2: string | null;
  city: string; state: string; stateCode: string; pincode: string; country: string; phone: string | null;
}

interface OrderSummary {
  id: string; orderNumber: string; projectId: string; projectName: string;
  buyerOrg: OrgRef; sellerOrg: OrgRef;
  status: OrderLifecycle; paymentStatus: PaymentStatus; fulfilmentStatus: FulfilmentStatus;
  currency: string; totalAmount: Money; amountPaid: Money;
  lineCount: number;
  shipments: { total: number; inTransit: number; delivered: number; received: number };
  createdAt: string;
}

interface OrderLineFulfilment { // every *Qty except orderedQty is derived from shipment_items
  orderItemId: string; name: string; description: string | null; unit: string | null;
  unitAmount: Money;
  orderedQty: number; cancelledQty: number;
  allocatedQty: number;  // on shipments not cancelled/returned, drafts included
  dispatchedQty: number; deliveredQty: number; acceptedQty: number; rejectedQty: number;
  remainingQty: number;  // orderedQty − cancelledQty − allocatedQty
}

interface OrderInstallmentView { // the customer's own schedule — shipments never touch it (D11)
  id: string; sequence: number; label: string | null; amount: Money;
  status: 'pending' | 'awaiting_payment' | 'paid' | 'cancelled';
  dueDate: string | null;
}

interface OrderValueSummary { // derived from shipment_items × the line's unitAmount
  dispatched: Money; delivered: Money; accepted: Money; rejected: Money;
}

interface OrderPaymentView { // where money stands against goods — what the gate reads (§7.1)
  releaseRule: ReleaseRule;
  amountPaid: Money;
  dispatchedValue: Money;
  coverageShortfall: Money; // > 0 blocks the next dispatch under `before_dispatch`
}

interface OrderFulfilmentDetail extends OrderSummary {
  shipTo: Address;                 // the order's default; a shipment may override
  releaseRule: ReleaseRule;
  value: OrderValueSummary;        // goods, in money
  lines: OrderLineFulfilment[];
  shipmentList: ShipmentSummary[];
  installments: OrderInstallmentView[]; // as chosen at checkout, unchanged since
  allowedActions: ('create_shipment')[];
}

interface ShipmentEvent {
  id: string; code: ShipmentEventCode; source: 'vendor' | 'carrier' | 'customer' | 'platform';
  description: string; location: string | null;
  occurredAt: string;  // when it happened (the carrier's scan time)
  recordedAt: string;  // when we learned of it
  actor: ActorRef | null; // null for carrier and system events
}

interface ShipmentSummary {
  id: string; shipmentNumber: string; orderId: string; orderNumber: string; projectId: string;
  buyerOrg: OrgRef; sellerOrg: OrgRef;
  status: ShipmentStatus; trackingStatus: TrackingStatus;
  carrier: string | null; trackingNumber: string | null; trackingUrl: string | null;
  itemCount: number; totalQty: number; value: Money; currency: string;
  expectedDeliveryAt: string | null; dispatchedAt: string | null;
  deliveredAt: string | null; receivedAt: string | null;
  lastEvent: Pick<ShipmentEvent, 'code' | 'description' | 'location' | 'occurredAt'> | null;
  createdAt: string; updatedAt: string;
}

interface ShipmentItem {
  id: string; orderItemId: string; name: string; unit: string | null;
  quantity: number; unitAmount: Money; value: Money;
  shippedMpn: string | null; manufacturer: string | null;   // what actually shipped
  dateCode: string | null; lotNumber: string | null;
  countryOfOrigin: string | null; packaging: string | null;
  receivedQty: number | null; acceptedQty: number | null;   // null until received (C7)
  rejectedQty: number | null; rejectionReason: string | null;
}

interface ShipmentDetail extends ShipmentSummary {
  shipFrom: Address; shipTo: Address;
  eWayBill: { number: string; validUntil: string } | null;
  packages: { count: number; totalWeightKg: number;
              boxes: { lengthCm: number; widthCm: number; heightCm: number; weightKg: number }[] } | null;
  readyAt: string | null; lastTrackedAt: string | null;
  items: ShipmentItem[];
  events: ShipmentEvent[];                                   // newest first
  documents: { documentId: string; kind: ShipmentDocumentKind; filename: string; attachedAt: string }[];
  orderPayment: OrderPaymentView;                            // order-level money vs goods (D11)
  allowedActions: string[];                                  // for the caller's side, §12.1
}
```

### 12.4 Vendor side

Base `/api/v1/vendor/orgs/{orgId}` — the vendor org is the order's seller. Any vendor member reads;
writes are open to any vendor member in v1, each recorded with its actor (§5.2).

| # | Method | Path | Purpose | Phase |
|---|---|---|---|---|
| V1 | GET | `/orders` | Sales orders to fulfil, with payment and fulfilment status | 2 |
| V2 | GET | `/orders/{orderId}` | One order: per-line remaining quantity, shipments, installments | 2 |
| V3 | POST | `/orders/{orderId}/shipments` | Create a draft shipment and allocate quantity | 2 (#6) |
| V4 | GET | `/shipments` | Dispatch inbox across every order | 2 |
| V5 | GET | `/shipments/{shipmentId}` | One shipment with items, timeline, documents, installment | 2 |
| V6 | PATCH | `/shipments/{shipmentId}` | Edit a draft or ready shipment — items, addresses, packages | 2 |
| V7 | POST | `/shipments/{shipmentId}/ready` | `draft → ready_to_dispatch` | 2 (#7) |
| V8 | POST | `/shipments/{shipmentId}/dispatch` | `ready_to_dispatch → dispatched` — carrier, AWB, e-way bill | 2 (#7) |
| V9 | PATCH | `/shipments/{shipmentId}/tracking` | Correct carrier / AWB / ETA after dispatch | 3b |
| V10 | POST | `/shipments/{shipmentId}/events` | Record a tracking scan by hand | 3b |
| V11 | POST | `/shipments/{shipmentId}/deliver` | `dispatched → delivered`, optional proof of delivery | 2 (#7) |
| V12 | POST | `/shipments/{shipmentId}/return` | `dispatched → returned` — undeliverable, allocation released | 2 |
| V13 | POST | `/shipments/{shipmentId}/cancel` | `draft / ready_to_dispatch → cancelled`, allocation released | 2 (#7) |
| V14 | POST | `/shipments/{shipmentId}/documents` | Attach an uploaded file; shares it to the buyer | 2 (#9) |
| V15 | DELETE | `/shipments/{shipmentId}/documents/{documentId}` | Detach before receipt; revokes the buyer's share | 2 (#9) |
| V16 | POST | `/shipments/{shipmentId}/tracking/refresh` | Pull the latest scans from the carrier now | 3b (#11d) |

#### V1 `GET /orders`

Query: `status`, `paymentStatus`, `fulfilmentStatus`, `projectId`, `search` (order number), `limit`, `offset`.

```json
{
  "orders": [
    {
      "id": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
      "orderNumber": "ORD-2026-000123",
      "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
      "projectName": "Sensor node v2 — pilot run",
      "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
      "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
      "status": "open",
      "paymentStatus": "partially_paid",
      "fulfilmentStatus": "partially_dispatched",
      "currency": "INR",
      "totalAmount": 22940000,
      "amountPaid": 6882000,
      "lineCount": 3,
      "shipments": { "total": 1, "inTransit": 1, "delivered": 0, "received": 0 },
      "createdAt": "2026-09-08T11:20:00.000Z"
    }
  ],
  "pagination": { "total": 1, "limit": 20, "offset": 0 }
}
```

#### V2 `GET /orders/{orderId}` → `OrderFulfilmentDetail`

The screen a vendor plans shipments from: `remainingQty` is what V3 may still allocate.

```json
{
  "id": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
  "orderNumber": "ORD-2026-000123",
  "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
  "projectName": "Sensor node v2 — pilot run",
  "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
  "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
  "status": "open",
  "paymentStatus": "partially_paid",
  "fulfilmentStatus": "partially_dispatched",
  "currency": "INR",
  "totalAmount": 22940000,
  "amountPaid": 6882000,
  "lineCount": 3,
  "shipments": { "total": 1, "inTransit": 1, "delivered": 0, "received": 0 },
  "createdAt": "2026-09-08T11:20:00.000Z",
  "shipTo": {
    "name": "Stores — Receiving", "company": "adg", "line1": "Plot 42, Sector 5, IMT Manesar",
    "line2": null, "city": "Gurugram", "state": "Haryana", "stateCode": "06",
    "pincode": "122052", "country": "IN", "phone": "+91-9810000000"
  },
  "lines": [
    {
      "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a51", "name": "STM32F103C8T6",
      "description": "STMicroelectronics · ARM Cortex-M3 MCU, LQFP-48", "unit": "pcs",
      "unitAmount": 18500, "orderedQty": 1000, "cancelledQty": 0, "allocatedQty": 600,
      "dispatchedQty": 600, "deliveredQty": 0, "acceptedQty": 0, "rejectedQty": 0, "remainingQty": 400
    },
    {
      "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a52", "name": "GRM188R71H104KA93D",
      "description": "Murata · 100nF 50V X7R 0603", "unit": "pcs",
      "unitAmount": 42, "orderedQty": 20000, "cancelledQty": 0, "allocatedQty": 20000,
      "dispatchedQty": 20000, "deliveredQty": 0, "acceptedQty": 0, "rejectedQty": 0, "remainingQty": 0
    },
    {
      "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a53", "name": "LM1117IMPX-3.3/NOPB",
      "description": "Texas Instruments · 3.3V LDO, SOT-223", "unit": "pcs",
      "unitAmount": 1800, "orderedQty": 2000, "cancelledQty": 0, "allocatedQty": 0,
      "dispatchedQty": 0, "deliveredQty": 0, "acceptedQty": 0, "rejectedQty": 0, "remainingQty": 2000
    }
  ],
  "shipmentList": [
    {
      "id": "7b1e4c93-5d2a-4f6b-9c8e-1a3d5f7b9e02", "shipmentNumber": "SHP-2026-000045",
      "orderId": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90", "orderNumber": "ORD-2026-000123",
      "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
      "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
      "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
      "status": "dispatched", "trackingStatus": "in_transit",
      "carrier": "Delhivery", "trackingNumber": "1234567890123",
      "trackingUrl": "https://www.delhivery.com/track/package/1234567890123",
      "itemCount": 2, "totalQty": 20600, "value": 11940000, "currency": "INR",
      "expectedDeliveryAt": "2026-09-15T12:30:00.000Z", "dispatchedAt": "2026-09-12T10:30:00.000Z",
      "deliveredAt": null, "receivedAt": null,
      "lastEvent": { "code": "in_transit", "description": "Arrived at hub", "location": "Bhiwandi Hub, MH", "occurredAt": "2026-09-13T02:14:00.000Z" },
      "createdAt": "2026-09-11T16:40:00.000Z", "updatedAt": "2026-09-13T02:20:11.000Z"
    }
  ],
  "releaseRule": "on_delivery",
  "value": { "dispatched": 11940000, "delivered": 0, "accepted": 0, "rejected": 0 },
  "installments": [
    { "id": "5d0e9a1b-2c3d-4e5f-9a6b-7c8d9e0f1a21", "sequence": 1, "label": "30% on order", "amount": 6882000, "status": "paid", "dueDate": null },
    { "id": "5d0e9a1b-2c3d-4e5f-9a6b-7c8d9e0f1a22", "sequence": 2, "label": "70% balance", "amount": 16058000, "status": "pending", "dueDate": null }
  ],
  "allowedActions": ["create_shipment"]
}
```

The two schedules read separately (§7.1). **Money:** the customer chose 30/70, so the schedule is
two rows summing to the order total — 6882000 + 16058000 = 22940000 — of which the first is paid.
**Goods:** shipment 1 carries 600 × 18500 + 20000 × 42 = 11940000 of value, which is what
`value.dispatched` reports. Nothing was carved, and no installment mentions a shipment. Had the
release rule been `before_dispatch`, that dispatch would have needed `amountPaid ≥ 11940000` —
6882000 was not enough, and the vendor would have waited for installment 2.

#### V3 `POST /orders/{orderId}/shipments`

```json
{
  "items": [
    { "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a51", "quantity": 600,
      "shippedMpn": "STM32F103C8T6", "manufacturer": "STMicroelectronics",
      "dateCode": "2531", "lotNumber": "GQ2Z8 93", "countryOfOrigin": "CN", "packaging": "tray" },
    { "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a52", "quantity": 20000,
      "shippedMpn": "GRM188R71H104KA93D", "manufacturer": "Murata",
      "dateCode": "2544", "lotNumber": null, "countryOfOrigin": "JP", "packaging": "tape_and_reel" }
  ],
  "shipTo": null,
  "shipFrom": null,
  "note": "Balance of the STM32s ships when the second lot clears QC."
}
```

- `shipTo: null` copies `orders.shipping_snapshot`; `shipFrom: null` copies the vendor's dispatch address.
- Locks the order lines, checks §5.7, writes a `created` event. No installment is created (D11).
- `201` → `ShipmentDetail` with `status: "draft"`, `trackingStatus: "not_dispatched"`, `allowedActions: ["edit", "ready", "cancel", "attach_document"]`.

| Status | `error.code` | When |
|---|---|---|
| 400 | `Bad Request` | Body invalid — empty `items`, `quantity` ≤ 0, a line twice |
| 404 | `ORDER_NOT_FOUND` | Not an order this vendor sells |
| 404 | `ORDER_ITEM_NOT_FOUND` | An `orderItemId` not on this order |
| 409 | `ORDER_NOT_OPEN` | Order is draft, closed, cancelled or expired |
| 409 | `SHIPMENT_OVER_ALLOCATED` | A line would exceed what is left — `details.lines` |

```json
{
  "error": {
    "message": "Allocation exceeds what is left to ship on 1 line",
    "code": "SHIPMENT_OVER_ALLOCATED",
    "details": { "lines": [ { "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a51", "requested": 500, "remaining": 400 } ] }
  },
  "requestId": "3f6a9c1e-2b4d-4e8f-a0c2-5d7e9f1b3a64"
}
```

#### V4 `GET /shipments`

Query: `status`, `trackingStatus`, `orderId`, `projectId`, `search` (shipment number / AWB), `limit`, `offset`.
→ `{ "shipments": ShipmentSummary[], "pagination": {…} }`, newest first — the same item shape as
`shipmentList` in V2.

#### V5 `GET /shipments/{shipmentId}` → `ShipmentDetail`

The same document the customer sees (C5), with the vendor's `allowedActions`. Full example under C5.

#### V6 `PATCH /shipments/{shipmentId}`

Body — every field optional: `items` (whole replacement, same shape as V3), `shipTo`, `shipFrom`,
`packages`, `note`. Allowed in `draft` and `ready_to_dispatch`; the allocation is re-derived under
the §5.7 lock. `200` → `ShipmentDetail`, event `updated`.
`409 SHIPMENT_NOT_EDITABLE` once dispatched; `409 SHIPMENT_OVER_ALLOCATED` as V3.

#### V7 `POST /shipments/{shipmentId}/ready`

```json
{ "packages": { "count": 2, "totalWeightKg": 14.5, "boxes": [
  { "lengthCm": 40, "widthCm": 30, "heightCm": 25, "weightKg": 8.0 },
  { "lengthCm": 35, "widthCm": 30, "heightCm": 20, "weightKg": 6.5 } ] } }
```

`packages` is required unless already set by V6. `200` → `ShipmentDetail`, `status:
"ready_to_dispatch"`, `readyAt` set, event `ready`.

#### V8 `POST /shipments/{shipmentId}/dispatch`

```json
{
  "carrier": "Delhivery",
  "trackingNumber": "1234567890123",
  "trackingUrl": "https://www.delhivery.com/track/package/1234567890123",
  "eWayBill": { "number": "321012345678", "validUntil": "2026-09-16T18:29:59.000Z" },
  "dispatchedAt": "2026-09-12T10:30:00.000Z",
  "expectedDeliveryAt": "2026-09-15T12:30:00.000Z"
}
```

`200` → `ShipmentDetail`, `status: "dispatched"`, `trackingStatus: "picked_up"`, events
`dispatched` (vendor). Registers the AWB for carrier sync when D8 is live.

| Status | `error.code` | When |
|---|---|---|
| 400 | `E_WAY_BILL_REQUIRED` | Shipment `value` at or above the configured e-way bill threshold and no `eWayBill` |
| 409 | `SHIPMENT_NOT_COVERED` | Release rule `before_dispatch` and paid value does not cover what would be dispatched — `details: { amountPaid, dispatchedValue, shortfall, nextInstallmentId }` |
| 409 | `INVALID_SHIPMENT_TRANSITION` | Not `ready_to_dispatch` |

#### V9 `PATCH /shipments/{shipmentId}/tracking`

Body: any of `carrier`, `trackingNumber`, `trackingUrl`, `eWayBill`, `expectedDeliveryAt`. Only while
`dispatched`. `200` → `ShipmentDetail`, event `tracking_updated` recording old → new in its payload.

#### V10 `POST /shipments/{shipmentId}/events`

For vendors whose carrier has no feed, or to add a note the carrier will not.

```json
{ "code": "out_for_delivery", "description": "With delivery associate, ETA before 6 pm", "location": "Manesar DC, HR", "occurredAt": "2026-09-15T04:05:00.000Z" }
```

`code` ∈ `picked_up · in_transit · out_for_delivery · delivery_attempted · delayed · exception · note`
(`delivered` goes through V11, so delivery always carries its own rules). Only while `dispatched`.

```json
{
  "event": {
    "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b45", "code": "out_for_delivery", "source": "vendor",
    "description": "With delivery associate, ETA before 6 pm", "location": "Manesar DC, HR",
    "occurredAt": "2026-09-15T04:05:00.000Z", "recordedAt": "2026-09-15T04:07:31.000Z",
    "actor": { "membershipId": "8a2c4e6f-1b3d-4a5c-9e7f-0b2d4f6a8c13", "name": "Rahul Verma" }
  },
  "trackingStatus": "out_for_delivery"
}
```

`trackingStatus` follows the newest `occurredAt`, so a late-arriving older scan does not move it back.

#### V11 `POST /shipments/{shipmentId}/deliver`

```json
{ "deliveredAt": "2026-09-15T09:42:00.000Z", "receivedByName": "S. Yadav (stores)", "proofOfDeliveryDocumentId": "b3d5f7a9-1c2e-4f6b-8d0a-2c4e6f8a0b17" }
```

`200` → `ShipmentDetail`, `status: "delivered"`, `trackingStatus: "delivered"`. The POD document, if
given, is attached as `proof_of_delivery` and shared to the buyer. A carrier `delivered` scan (§12.6)
does the same without this call. The customer's schedule is unaffected — it runs on its own dates.

#### V12 `POST /shipments/{shipmentId}/return`

`{ "reason": "Consignee premises closed — 3 attempts", "returnedAt": "2026-09-18T07:00:00.000Z" }` →
`status: "returned"`, `trackingStatus: "returned_to_origin"`. Its quantity returns to `remainingQty`
so it can ship again, and `value.dispatched` drops by that shipment's value.

#### V13 `POST /shipments/{shipmentId}/cancel`

`{ "reason": "Lot failed incoming QC" }` → `status: "cancelled"`. Only before dispatch. Allocation
released; the installment schedule is untouched (D11).

#### V14 `POST /shipments/{shipmentId}/documents`

```json
{ "documentId": "d4e6f8a0-2b3c-4d5e-9f6a-7b8c9d0e1f23", "kind": "certificate_of_conformance" }
```

The document must be the vendor's own (uploaded first). Writes `shipment_documents` and a
`document_shares` row to the buyer. `201` →
`{ "documentId": "…", "kind": "certificate_of_conformance", "filename": "CoC-STM32-lot-GQ2Z8.pdf", "attachedAt": "2026-09-12T09:02:11.000Z" }`.
`404 DOCUMENT_NOT_FOUND`; `409 SHIPMENT_DOCUMENT_EXISTS`.

#### V15 `DELETE /shipments/{shipmentId}/documents/{documentId}`

`204`. Before the shipment is `received`; revokes the buyer's share. The file stays in the vendor's
library.

#### V16 `POST /shipments/{shipmentId}/tracking/refresh`

Pulls from the provider synchronously (D8). `200` →
`{ "trackingStatus": "in_transit", "newEvents": 2, "lastTrackedAt": "2026-09-13T06:00:04.000Z" }`.
`409 TRACKING_NOT_AVAILABLE` when the carrier has no integration; rate-limited per shipment.

### 12.5 Customer side

Base `/api/v1/customer/orgs/{orgId}` — the customer org is the buyer. Any member reads; receiving
(C7) and reporting an issue (C8) are open to any member in v1, each recorded with its actor.

| # | Method | Path | Purpose | Phase |
|---|---|---|---|---|
| C1 | GET | `/orders` | Purchase orders, with payment and fulfilment status | 3 (#10) |
| C2 | GET | `/orders/{orderId}` | One order: per-line delivered / accepted quantity, shipments, installments | 3 (#10) |
| C3 | GET | `/projects/{projectId}/shipments` | Every shipment on a project, across all its vendors | 3 (#10) |
| C4 | GET | `/shipments` | Inbound tracking board across projects | 3 (#10) |
| C5 | GET | `/shipments/{shipmentId}` | One shipment with items, timeline, documents, and where the order's money stands | 3 (#10) |
| C6 | GET | `/shipments/{shipmentId}/events` | The tracking timeline alone — cheap to poll | 3b (#11b) |
| C7 | POST | `/shipments/{shipmentId}/receive` | `delivered → received` with accepted / rejected quantity | 3 (#11) |
| C8 | POST | `/shipments/{shipmentId}/issues` | Report a problem — not received, damaged, wrong items | 3 |
| — | POST | `/payments/installments/{installmentId}/pay` + `/verify` | Pay the next row of the order's own schedule | existing |
| — | GET | `/documents/{documentId}` | Download a shipment document shared by the vendor | existing |

#### C1 `GET /orders`

Query: `status`, `paymentStatus`, `fulfilmentStatus`, `projectId`, `sellerOrgId`, `search`, `limit`, `offset`.
→ `{ "orders": OrderSummary[], "pagination": {…} }` — the same item shape as V1.

#### C2 `GET /orders/{orderId}` → `OrderFulfilmentDetail`

The same document as V2, with `allowedActions: []` (a customer does not create shipments). A
multi-vendor component sourcing project has one order per vendor, so the project screen reads C3 and
drills into C2 per vendor.

#### C3 `GET /projects/{projectId}/shipments`

```json
{
  "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
  "summary": { "orders": 2, "shipments": 3, "inTransit": 1, "delivered": 1, "received": 1, "exceptions": 0 },
  "shipments": [ "ShipmentSummary, newest first — the same shape as V2's shipmentList" ]
}
```

#### C4 `GET /shipments`

Query: `trackingStatus`, `status`, `projectId`, `sellerOrgId`, `expectedBefore`, `search`, `limit`, `offset`.
→ `{ "shipments": ShipmentSummary[], "pagination": {…} }`. `trackingStatus=exception,delayed` is the
"needs attention" filter.

#### C5 `GET /shipments/{shipmentId}` → `ShipmentDetail`

Shipment 1 of the V2 order, in transit, as the customer sees it:

```json
{
  "id": "7b1e4c93-5d2a-4f6b-9c8e-1a3d5f7b9e02",
  "shipmentNumber": "SHP-2026-000045",
  "orderId": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
  "orderNumber": "ORD-2026-000123",
  "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
  "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
  "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
  "status": "dispatched",
  "trackingStatus": "in_transit",
  "carrier": "Delhivery",
  "trackingNumber": "1234567890123",
  "trackingUrl": "https://www.delhivery.com/track/package/1234567890123",
  "itemCount": 2,
  "totalQty": 20600,
  "value": 11940000,
  "currency": "INR",
  "expectedDeliveryAt": "2026-09-15T12:30:00.000Z",
  "dispatchedAt": "2026-09-12T10:30:00.000Z",
  "deliveredAt": null,
  "receivedAt": null,
  "lastEvent": { "code": "in_transit", "description": "Arrived at hub", "location": "Bhiwandi Hub, MH", "occurredAt": "2026-09-13T02:14:00.000Z" },
  "createdAt": "2026-09-11T16:40:00.000Z",
  "updatedAt": "2026-09-13T02:20:11.000Z",
  "shipFrom": {
    "name": "Dispatch — Bay 3", "company": "Arrow Components India", "line1": "Unit 7, Logistics Park",
    "line2": "Bhiwandi–Nashik Highway", "city": "Bhiwandi", "state": "Maharashtra", "stateCode": "27",
    "pincode": "421302", "country": "IN", "phone": "+91-2226000000"
  },
  "shipTo": {
    "name": "Stores — Receiving", "company": "adg", "line1": "Plot 42, Sector 5, IMT Manesar",
    "line2": null, "city": "Gurugram", "state": "Haryana", "stateCode": "06",
    "pincode": "122052", "country": "IN", "phone": "+91-9810000000"
  },
  "eWayBill": { "number": "321012345678", "validUntil": "2026-09-16T18:29:59.000Z" },
  "packages": { "count": 2, "totalWeightKg": 14.5, "boxes": [
    { "lengthCm": 40, "widthCm": 30, "heightCm": 25, "weightKg": 8.0 },
    { "lengthCm": 35, "widthCm": 30, "heightCm": 20, "weightKg": 6.5 } ] },
  "readyAt": "2026-09-12T09:10:00.000Z",
  "lastTrackedAt": "2026-09-13T02:20:11.000Z",
  "items": [
    {
      "id": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b51", "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a51",
      "name": "STM32F103C8T6", "unit": "pcs", "quantity": 600, "unitAmount": 18500, "value": 11100000,
      "shippedMpn": "STM32F103C8T6", "manufacturer": "STMicroelectronics",
      "dateCode": "2531", "lotNumber": "GQ2Z8 93", "countryOfOrigin": "CN", "packaging": "tray",
      "receivedQty": null, "acceptedQty": null, "rejectedQty": null, "rejectionReason": null
    },
    {
      "id": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b52", "orderItemId": "a1f0c6e2-3b4d-4e5f-8a9b-0c1d2e3f4a52",
      "name": "GRM188R71H104KA93D", "unit": "pcs", "quantity": 20000, "unitAmount": 42, "value": 840000,
      "shippedMpn": "GRM188R71H104KA93D", "manufacturer": "Murata",
      "dateCode": "2544", "lotNumber": null, "countryOfOrigin": "JP", "packaging": "tape_and_reel",
      "receivedQty": null, "acceptedQty": null, "rejectedQty": null, "rejectionReason": null
    }
  ],
  "events": [
    { "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b44", "code": "in_transit", "source": "carrier", "description": "Arrived at hub", "location": "Bhiwandi Hub, MH", "occurredAt": "2026-09-13T02:14:00.000Z", "recordedAt": "2026-09-13T02:20:11.000Z", "actor": null },
    { "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b43", "code": "picked_up", "source": "carrier", "description": "Shipment picked up", "location": "Bhiwandi, MH", "occurredAt": "2026-09-12T14:05:00.000Z", "recordedAt": "2026-09-12T14:30:02.000Z", "actor": null },
    { "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b42", "code": "dispatched", "source": "vendor", "description": "Handed to Delhivery, AWB 1234567890123", "location": null, "occurredAt": "2026-09-12T10:30:00.000Z", "recordedAt": "2026-09-12T10:31:40.000Z", "actor": { "membershipId": "8a2c4e6f-1b3d-4a5c-9e7f-0b2d4f6a8c13", "name": "Rahul Verma" } },
    { "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b41", "code": "ready", "source": "vendor", "description": "Packed — 2 boxes, 14.5 kg", "location": null, "occurredAt": "2026-09-12T09:10:00.000Z", "recordedAt": "2026-09-12T09:10:00.000Z", "actor": { "membershipId": "8a2c4e6f-1b3d-4a5c-9e7f-0b2d4f6a8c13", "name": "Rahul Verma" } },
    { "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b40", "code": "created", "source": "vendor", "description": "Shipment created — 2 lines, 20,600 pcs", "location": null, "occurredAt": "2026-09-11T16:40:00.000Z", "recordedAt": "2026-09-11T16:40:00.000Z", "actor": { "membershipId": "8a2c4e6f-1b3d-4a5c-9e7f-0b2d4f6a8c13", "name": "Rahul Verma" } }
  ],
  "documents": [
    { "documentId": "d4e6f8a0-2b3c-4d5e-9f6a-7b8c9d0e1f21", "kind": "packing_list", "filename": "PL-SHP-2026-000045.pdf", "attachedAt": "2026-09-12T09:01:40.000Z" },
    { "documentId": "d4e6f8a0-2b3c-4d5e-9f6a-7b8c9d0e1f23", "kind": "certificate_of_conformance", "filename": "CoC-STM32-lot-GQ2Z8.pdf", "attachedAt": "2026-09-12T09:02:11.000Z" },
    { "documentId": "d4e6f8a0-2b3c-4d5e-9f6a-7b8c9d0e1f24", "kind": "e_way_bill", "filename": "EWB-321012345678.pdf", "attachedAt": "2026-09-12T10:29:05.000Z" }
  ],
  "orderPayment": { "releaseRule": "on_delivery", "amountPaid": 6882000, "dispatchedValue": 11940000, "coverageShortfall": 0 },
  "allowedActions": ["report_issue"]
}
```

The vendor's V5 returns the same document with `allowedActions: ["update_tracking", "add_event",
"deliver", "return", "attach_document"]`.

#### C6 `GET /shipments/{shipmentId}/events`

Query: `since` (ISO time — only events recorded after it, for polling).

```json
{
  "shipmentId": "7b1e4c93-5d2a-4f6b-9c8e-1a3d5f7b9e02",
  "status": "dispatched",
  "trackingStatus": "out_for_delivery",
  "expectedDeliveryAt": "2026-09-15T12:30:00.000Z",
  "lastTrackedAt": "2026-09-15T04:07:31.000Z",
  "events": [
    { "id": "e9c1b2a3-4d5e-4f6a-8b7c-9d0e1f2a3b45", "code": "out_for_delivery", "source": "carrier", "description": "Out for delivery", "location": "Manesar DC, HR", "occurredAt": "2026-09-15T04:05:00.000Z", "recordedAt": "2026-09-15T04:07:31.000Z", "actor": null }
  ]
}
```

#### C7 `POST /shipments/{shipmentId}/receive`

```json
{
  "receivedAt": "2026-09-15T11:15:00.000Z",
  "items": [
    { "shipmentItemId": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b51", "receivedQty": 600, "acceptedQty": 590, "rejectedQty": 10, "rejectionReason": "Bent pins on 10 units (tray corner crushed)" },
    { "shipmentItemId": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b52", "receivedQty": 20000, "acceptedQty": 20000, "rejectedQty": 0, "rejectionReason": null }
  ],
  "note": "Reel labels match PO. 10 STM32 quarantined.",
  "addToInventory": true
}
```

- Every shipment item must be listed; `acceptedQty + rejectedQty = receivedQty`; `receivedQty` ≤ `quantity`.
- `addToInventory: true` posts a `stock_received` `inventory_item_events` row per accepted MPN into
  the buyer's inventory (`docs/26`), with `{ shipmentId, shipmentItemId, orderId }` in `details` —
  the automatic arrival path the inventory schema already reserves.
- `200` → `ShipmentDetail` with `status: "received"`, the item quantities filled, event `received`,
  plus the order's recomputed `fulfilmentStatus`:

```json
{
  "shipment": { "…": "ShipmentDetail — status received, items with received / accepted / rejected quantities" },
  "order": { "id": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90", "status": "open", "paymentStatus": "partially_paid", "fulfilmentStatus": "partially_delivered" },
  "inventory": { "itemsUpdated": 2, "quantityAdded": 20590 }
}
```

| Status | `error.code` | When |
|---|---|---|
| 400 | `RECEIPT_QTY_MISMATCH` | A line's accepted + rejected ≠ received, received > shipped, or a line missing — `details.lines` |
| 409 | `INVALID_SHIPMENT_TRANSITION` | Not `delivered` |

#### C8 `POST /shipments/{shipmentId}/issues`

```json
{ "type": "damaged_in_transit", "description": "Outer box crushed on one corner, tray visible", "documentIds": ["c2d4e6f8-0a1b-4c2d-8e3f-4a5b6c7d8e91"] }
```

`type` ∈ `not_received · damaged_in_transit · wrong_items · short_quantity · other`. Allowed from
`dispatched` onward. `201` → the `ShipmentEvent` (`code: "issue_reported"`, `source: "customer"`).
Photos are the customer's own uploaded documents, shared to the vendor. Resolution (return,
replacement, credit) is outside v1 (§10).

### 12.6 Tracking ingestion — neither portal (D8)

| Path | What |
|---|---|
| Vendor-entered | V10 and V11 — works for every carrier, from day one. |
| Webhook | `POST /api/v1/webhooks/carriers/{provider}` — mounted beside the Razorpay webhook with the raw body, HMAC-verified. Matches the shipment by `(carrier, trackingNumber)`; an unknown AWB is logged and answered `202` so the provider stops retrying. |
| Polling | A worker on the existing queue-worker (`workers/queueWorker.ts`) refreshes `dispatched` shipments whose provider has no webhook, every few hours until `delivered` or `returned`, backing off on errors. V16 is the same pull on demand. |

Every provider status is normalised to one `TrackingStatus` before it is stored, so the frontend knows
one vocabulary however many carriers are added:

| Provider says (examples) | `TrackingStatus` | Also does |
|---|---|---|
| Manifested · Pickup scheduled · Picked up | `picked_up` | — |
| In transit · Reached hub · Departed facility | `in_transit` | — |
| Out for delivery · Dispatched from DC | `out_for_delivery` | — |
| Delivery attempted · Consignee unavailable | `delivery_attempted` | — |
| Delayed · Misrouted · Weather | `delayed` | — |
| Damaged · Lost · Held at customs | `exception` | Notifies both sides |
| Delivered | `delivered` | Moves `status → delivered` (source `carrier`), same effects as V11 |
| RTO initiated · RTO delivered | `returned_to_origin` | Vendor confirms with V12 |

Carrier events are **idempotent**: `shipment_events.external_event_id` with a unique
`(shipment_id, source, external_event_id)` means a redelivered webhook or an overlapping poll inserts
nothing twice. `shipments.tracking_status` and `last_tracked_at` are denormalised onto the shipment so
the lists (V4, C4) filter without scanning events; they are rewritten only when an event is newer
than the last one applied. These three columns are the schema delta over §5 (Phase 3b, #11a).

### 12.7 Who can do what, by status

| `status` | Vendor `allowedActions` | Customer `allowedActions` |
|---|---|---|
| `draft` | `edit`, `ready`, `cancel`, `attach_document` | — |
| `ready_to_dispatch` | `edit`, `dispatch`, `cancel`, `attach_document` | `pay_installment` while the schedule has an unpaid row — required under `before_dispatch` when `coverageShortfall > 0` |
| `dispatched` | `update_tracking`, `add_event`, `deliver`, `return`, `attach_document` | `report_issue` |
| `delivered` | `attach_document` | `receive`, `report_issue`, `pay_installment` while the schedule has an unpaid row |
| `received` | — | `report_issue`, `pay_installment` while the schedule has an unpaid row |
| `returned` · `cancelled` | — | — |

### 12.8 Open points that change these contracts

| # | Question | Affects |
|---|---|---|
| 1 | Release rule default and where it is set (D3) | V8 gate, `releaseRule` values, C5 `allowedActions` |
| 2 | Tracking provider (D8) | V16, §12.6, whether V10 stays the main path |
| 3 | Who may receive — any member, or a role | C7 |
| 4 | E-way bill threshold: platform config or per vendor | V8 `E_WAY_BILL_REQUIRED` |
| 5 | Does receive always post to inventory, or only on request | C7 `addToInventory` |
| 6 | Notifications on dispatch / exception / delivery (email, in-app) | V8, §12.6, C8 |
| 7 | Tax invoice per shipment (D1, Phase 5) — attached by V14 or generated | V14 `tax_invoice`, C5 `documents` |

---

## 13. Build checklist — what changes, task by task

Expands §5.5 and §11 with what each existing table holds **today** versus what it gains, and an
ordered task list. Verified against the schema on `main` at `4612818`.

### 13.0 Settle before any schema work

| # | Question | Blocks |
|---|---|---|
| A | Release rule default (D3), now a **coverage** gate (§7.1): `on_delivery` or `before_dispatch`, frozen on the order from vendor terms. Recommended `on_delivery`; `before_dispatch` needs a new commercial term, since the profile has only `paymentAdvancePct` / `paymentAfterDeliveryPct` | T2 (column), T9 |
| B | Tracking source (D8): vendor-entered only in v1, or an aggregator from the start | T14, T15 |
| C | ~~When a shipment installment is carved~~ — **Decided (D11): never.** A shipment creates no installment | — |
| D | ~~Checkout split~~ — **Decided: the customer's own split stands** (docs/12 #8 holds, D11) | — |
| E | `ship_to` in another state changes the place of supply, but order tax is frozen at checkout. v1: refuse a different state, or re-tax per shipment | T5, T10 |
| F | ~~Does a `closed` order free the slot~~ — **Decided (D10): no.** One live order per vendor per project, as PO/PI; the index predicate is untouched | — |
| G | Who may receive (C7) — any member or a role — and whether receiving always posts to inventory | T12 |
| H | Assembly and fab emit one placeholder line (`quantity: 20`, `unit: 'NoS'`). Real lines are needed before their orders can ship in parts | after v1 |
| I | ~~Closing on inspection or delivery~~ — **Decided: inspection.** The fulfilment axis gains `partially_received` and `received` | — |
| J | ~~`closed_reason` and hold columns~~ — **Decided: add both** — `closed_reason` (`completed · short_closed · superseded`), `held_at`, `hold_reason` | — |

### 13.1 Existing tables — today → change

`orders` **already carries the vendor**: `seller_org_id` (the seller of record, `RESTRICT`) beside
`org_id` (the buyer, `CASCADE`). No new party column is needed anywhere.

| Table | What it holds today | What changes | Why |
|---|---|---|---|
| `orders` | `org_id` (buyer), `project_id` (restrict), **`seller_org_id` (vendor, restrict)**, `order_number`, `status` (`draft · awaiting_payment · partially_paid · paid · fulfilled · cancelled · expired`), currency, `subtotal/discount/tax/rounding/total_amount`, `amount_paid`, `place_of_supply`, seller/buyer tax ids, `billing_snapshot`, `shipping_snapshot`, `expires_at`, indexes on org and project, partial unique `(project_id, seller_org_id)` where status not in (`cancelled`,`expired`) | **Split the status axis** — `status` becomes lifecycle (`draft · open · closed · cancelled · expired`); **add** `payment_status` (`unpaid · partially_paid · paid`) and `fulfilment_status` (`unfulfilled · partially_dispatched · dispatched · partially_delivered · delivered · partially_received · received`); **add** `release_rule`, `closed_reason`, `held_at`, `hold_reason`; backfill per §3.1; the partial unique index keeps today's predicate — `closed` still holds the slot (D10) | One enum cannot say "fully paid, half shipped" |
| `order_items` | `order_id` (cascade), `installment_id` (nullable, never set), `service_type`, `ref_type`/`ref_id`, `name`, `quantity`, `unit`, `unit_amount`, `gross/discount/taxable/tax/line_total`, `tax_components`, `metadata`, index on order | **Add** `cancelled_quantity` (int, default 0) for short-close; **add** `unique (id, order_id)` so `shipment_items` can point a composite FK at it | Shipped quantity is derived from allocations; a line must not be allocated from another order |
| `order_installments` | `order_id` (cascade), `sequence`, `label`, `kind` (`financial · milestone` — only `financial` used), `amount`, `status`, `due_date`, `settled_payment_id`, unique `(order_id, sequence)` | **No change** (D11) — the customer's own split stands, and sequential payment with it | Money and goods are two schedules joined by value, not by a row link (§7.1) |
| `number_sequences` | Global `(kind, series)` counters with `prefix`, `next_value`; kinds `order`, `receipt` (invoice / proforma / credit_note commented). Numbers read `ORD/2026-27/0045` | **Add** enum value `shipment`; series = financial year, prefix `SHP/<series>/` | Shipment numbers allocated like order numbers, in the shipment's own transaction |
| `documents`, `document_shares` | Library plus `(document, project, audience org)` shares — built and live since `0076`–`0078` | **No change.** Shipment files are ordinary documents, shared to the counterparty, indexed by the new `shipment_documents` | One file store, already solved (docs/26) |
| `inventory_items`, `inventory_item_events` | Per-org stock; events carry an open `event_type`, `details` jsonb, and a null member for system entries | **No change.** Receiving writes `stock_received` with `{ shipmentId, shipmentItemId, orderId }` in `details` | The automatic-arrival path the inventory schema explicitly reserved |
| `payments`, `payment_events`, `receipts` | Live and unchanged by this plan | **No schema change.** Settlement writes `payment_status` instead of `status`; sequencing relaxes (§7.1) | The status split moves where a capture lands |
| `invoices`, `invoice_items`, `credit_notes`, `refunds` | Commented out as PHASE 2 | **Phase 5 only:** re-enable with `shipment_id` and a partial unique "one live `tax_invoice` per shipment" | One tax invoice per shipment (D1) |
| `po_pi_agreements`, `projects`, `rfq_recipients` | — | **No change.** A shipment hangs off the order, not the RFQ | Fulfilment must survive a revoked relationship |

### 13.2 New tables

| Table | Shape | Notes |
|---|---|---|
| `shipments` | §5.2, plus `tracking_status` and `last_tracked_at` from §12.6 | `order_id` RESTRICT; denormalised `project_id`, `org_id`, `seller_org_id` with a composite FK back to `orders`; `ship_from`/`ship_to` snapshots; carrier, AWB, e-way bill, packages; one timestamp and actor per transition |
| `shipment_items` | §5.3 | Unique `(shipment_id, order_item_id)`; composite FK `(order_item_id, order_id)`; `quantity > 0`; shipped MPN and traceability; inspection quantities |
| `shipment_events` | §5.4, plus `external_event_id` | Append-only; unique `(shipment_id, source, external_event_id)` makes carrier webhooks and polling idempotent — the `dedupe_key` idea `payment_events` already uses |
| `shipment_documents` | `(shipment_id, document_id, kind)` | Unique per pair; the share to the counterparty is a `document_shares` row written in the same transaction |

### 13.3 Enums

| Enum | Action |
|---|---|
| `order_status` | Keep the type, stop using the money values. Postgres cannot remove enum values, so lifecycle gets **new** columns and types rather than an in-place rewrite |
| `order_payment_status`, `order_fulfilment_status` | New |
| `shipment_status`, `shipment_tracking_status`, `shipment_document_kind`, `shipment_event_source`, `order_release_rule`, `order_closed_reason` | New |
| `number_sequence_kind` | `ALTER TYPE … ADD VALUE 'shipment'` — a value cannot be used in the transaction that adds it, so no backfill may reference it in the same migration |

### 13.4 Task list

One task at a time; each lands as its own commit with its Swagger entry (CLAUDE.md §14).

| # | Task | Done when |
|---|---|---|
| T1 | Settle §13.0 A–G (H can wait) | Recorded in this doc as decisions |
| T2 | Migration: new enums + `orders` split columns + §3.1 backfill + index swap | Generated SQL reviewed; backfill verified on a rolled-back copy; **not applied** |
| T3 | Migration: `order_items.cancelled_quantity` + `unique (id, order_id)`; `number_sequences` kind `shipment` | Same, in the same migration set as T2. `order_installments` is untouched (D11) |
| T4 | Migration: `shipments`, `shipment_items`, `shipment_events`, `shipment_documents` | Same; the four tables reviewed against §13.2 |
| T5 | Read paths: vendor orders (V1, V2) and customer orders (C1, C2) with the derived per-line quantities | Endpoints + docs; quantities match a hand-checked order |
| T6 | Create a shipment with allocation under the §5.7 lock (V3) | Over-allocation refused; two concurrent creates cannot over-allocate |
| T7 | Edit, ready, cancel (V6, V7, V13) | Allocation released on cancel; §12.7 matrix enforced |
| T8 | Derived value figures (dispatched · delivered · accepted) and the coverage gate (§7.1) | Under `before_dispatch`, dispatch is refused while `amount_paid` does not cover the dispatched value; the installment schedule is never written to |
| T9 | Dispatch (V8) with the coverage gate and e-way bill rule | `SHIPMENT_NOT_COVERED` when paid value is behind dispatched value under `before_dispatch`; carrier and AWB required |
| T10 | Deliver and return (V11, V12); recompute `fulfilment_status` in every transition | Order reaches `dispatched` / `partially_delivered` correctly |
| T11 | Shipment documents (V14, V15) with the share to the counterparty | Customer can download; detach revokes |
| T12 | Receive and inspect (C7), including the inventory posting (T1-G) | Accepted stock appears in the buyer's inventory with the shipment in `details`; rejected quantity never does |
| T12b | Replacement shipments (D9): `replacement_of_shipment_item_id`, excluded from the §5.7 ceiling, plus the resolution state on the rejected line | A rejected 2,000 units can be re-shipped and received; the order closes only once every rejection reads `replaced`, `written_off` or `pending_credit` |
| T13 | Customer shipment reads (C3, C4, C5) and issue reporting (C8) | Project and dashboard views list every vendor's shipments |
| T14 | Tracking events by hand (V10), tracking correction (V9), customer timeline (C6) | `tracking_status` follows the newest scan, never an older one |
| T15 | Carrier ingestion (D8): webhook + normaliser + polling worker + refresh (V16) | A replayed webhook inserts nothing twice; a `delivered` scan closes the shipment |
| T16 | Settlement writes `payment_status`; the order closes when paid and delivered | An order that is fully paid and fully received reads `closed` |
| T17 | Short-close a line and cancel its unshipped balance (Phase 5, D5) | `cancelled_quantity` set; the unpaid installments covering it cancelled |
| T18 | Invoices per shipment, refunds, credit notes (Phase 5, D1, D5, D6) | One live tax invoice per shipment |

**Migration timing.** T2–T4 drop nothing, so they are safe to apply before their code ships — unlike
`0078`. The one exception is the `orders.status` swap: keep the old column until every reader moves,
then drop it in a later migration, applied at merge.
