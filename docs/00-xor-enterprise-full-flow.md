# 00 — XOR Enterprise, end to end

The whole flow on one page: what a customer and a vendor actually do, in order, and which rows
move when they do it. Component sourcing is the worked example because it exercises every stage;
fabrication, assembly and box build follow the same spine from the PO onwards.

**Kept as Mermaid on purpose.** These diagrams are text, so they diff in a pull request, render in
GitHub and in VS Code, and cannot drift into a picture nobody can edit. When a state machine
changes, the change shows up in review as a line, not as a screenshot somebody forgot to redraw.

> **Reading the diagrams:** every state name below is a real enum value, and every endpoint is a
> real route. If a diagram and the code disagree, the code is right and this file is a bug.

---

## 1. The spine

```mermaid
flowchart LR
  A[Project created] --> B[RFQ to vendors]
  B --> C[Vendors quote]
  C --> D[Customer accepts one]
  D --> E[PO / PI handshake]
  E --> F[Checkout: order + installments]
  F --> G[Payment]
  G --> H[Vendor dispatches]
  H --> I[Receipt at the gate]
  I --> J[GRN]
  J --> K[Inspection IQC]
  K --> L[Stock]

  style E fill:#fff3cd,stroke:#856404
  style H fill:#d1ecf1,stroke:#0c5460
  style L fill:#d4edda,stroke:#155724
```

Three moments change who is in control: **the PO/PI handshake** (nothing is payable until both
sides sign), **dispatch** (the first irreversible act, and where the buyer's receipt is born), and
**IQC approval** (where material finally becomes stock).

---

## 2. Stage by stage

| # | Stage | Who | Endpoint | What it writes |
|---|---|---|---|---|
| 1 | Create the project, upload the BOM | Customer | `POST /customer/orgs/{org}/component-sourcing/projects` · `POST …/uploads/bom` | `cs_projects`, `bom_line_items` |
| 2 | Enrichment resolves each line to a catalogue part | *System* | — (worker) | `bom_line_items.component_id`, distributor offers |
| 3 | Send the RFQ | Customer | `POST /customer/orgs/{org}/rfq` | `rfq_recipients` — the row IS the vendor's access |
| 4 | Vendor prices the BOM | Vendor | `POST /vendor/orgs/{org}/component-sourcing/projects/{project}/quotes` | `bom_quote_offers` (`source: vendor`) |
| 5 | Vendor forwards its quote | Vendor | `PUT /vendor/…/projects/{project}/quotes/selection` | `bom_quote_org_selections` |
| 6 | Customer accepts one vendor per line | Customer | `PUT /customer/…/component-sourcing/projects/{project}/selections` | `bom_quote_lines.accepted_org_selection_id` |
| 7 | Customer issues the PO | Customer | `POST /customer/orgs/{org}/po/projects/{project}` | `po_pi_agreements` — allocates `PO/2026-27/0001` |
| 8 | Vendor accepts, issues the PI | Vendor | `POST /vendor/…/po/projects/{project}/po-response` → `…/pi` | seller tax snapshot frozen |
| 9 | Customer accepts the PI | Customer | `POST /customer/…/po/projects/{project}/pi-response` | `pi_accepted` — **checkout unlocks here** |
| 10 | Checkout | Customer | `POST /customer/orgs/{org}/payments/checkout` | `orders`, `order_items`, `order_installments` |
| 11 | Pay | Customer | `POST …/payments/installments/{id}/pay` → verify / webhook | `payments`, `order.amount_paid` |
| 12 | Plan the consignment | Vendor | `POST /vendor/…/orders/{id}/shipments` | `shipments` (draft), `shipment_items` |
| 13 | Pack | Vendor | `POST …/shipments/{id}/transition` `ready` | `ready_at`, packing list |
| 14 | **Dispatch** | Vendor | `POST …/shipments/{id}/transition` `dispatch` | `dispatched`, **and the buyer's `inwards` receipt** |
| 15 | Track | Vendor | `PATCH …/tracking` · `POST …/events` | `shipment_events` |
| 16 | Truck arrives | Customer | `PATCH /customer/orgs/{org}/inwards/{id}/gate-entry` | `arrived_at`, vehicle, cartons |
| 17 | Count | Customer | `PATCH …/inwards/{id}/lines/{lineId}` | `inward_lines.received_qty` |
| 18 | Verify | Customer | `POST …/inwards/{id}/verify` | `verified` — the point a GRN may be cut |
| 19 | Cut the GRN | Customer | `POST …/inwards/{id}/grns` | `grns` (draft), `grn_lines` per package |
| 20 | Issue the GRN | Customer | `POST …/grns/{id}/issue` | `issued` → fans out one IQC task per line |
| 21 | Inspect | Customer (quality) | `POST …/iqc/tasks/{id}/start` → `…/submit` | sample results, pass/fail counts |
| 22 | Approve | Customer (manager) | `POST …/iqc/tasks/{id}/approve` | **stock credited**, verdict written back |

---

## 3. The handshake that gates the money

```mermaid
stateDiagram-v2
  [*] --> po_issued: customer issues PO
  po_issued --> po_accepted: vendor accepts
  po_issued --> po_rejected: vendor rejects
  po_accepted --> pi_issued: vendor issues PI
  pi_issued --> pi_accepted: customer accepts
  pi_issued --> pi_rejected: customer rejects
  pi_accepted --> [*]: checkout allowed
  po_rejected --> po_issued: raised again, same number
  pi_rejected --> po_issued: raised again, same number
```

Checkout refuses anything but `pi_accepted`. A rejected PO raised again **keeps its number** — it
is the same commitment revised.

---

## 4. The consignment

```mermaid
stateDiagram-v2
  [*] --> draft: vendor plans it
  draft --> ready_to_dispatch: packed
  draft --> cancelled
  ready_to_dispatch --> dispatched: leaves — creates the receipt
  ready_to_dispatch --> cancelled
  dispatched --> delivered
  dispatched --> returned
  delivered --> received: customer signs off
```

`status` is the lifecycle; `tracking_status` moves separately with the carrier's scans, so a
consignment sits at `dispatched` while tracking runs `picked_up → in_transit → out_for_delivery`.

**Dispatch is where the two sides meet:** in one transaction the shipment flips *and* the buyer's
receipt is created, with the vendor's declared lines, the PO number and the sender's name.

---

## 5. Receiving, and where stock actually happens

```mermaid
flowchart TD
  D([Vendor dispatches]) -->|same transaction| R[inwards: expected]
  R -->|gate-entry| P[in_progress]
  P -->|count the lines| P
  P -->|verify| V[verified]
  V -->|cut a GRN| G[grns: draft]
  G -->|issue| I[grns: issued]
  I -->|one task per line| T[iqc_tasks: awaiting_iqc]
  T -->|inspect| S[pending_approval]
  S -->|approve| A[approved]
  A -->|credits| ST[(inventory stock)]
  S -->|reject| X[rejected]

  style R fill:#d1ecf1,stroke:#0c5460
  style ST fill:#d4edda,stroke:#155724
  style X fill:#f8d7da,stroke:#721c24
```

**Stock moves on IQC approval, not on GRN issue.** That is the single most misread part of this
flow — issuing a GRN only creates the inspection tasks.

---

## 6. The two axes of an order

An order answers three questions that move independently, which is why one status could never
carry them:

```mermaid
flowchart LR
  subgraph lifecycle
    L1[draft] --> L2[open] --> L3[closed]
    L2 --> L4[cancelled]
    L2 --> L5[expired]
  end
  subgraph money
    M1[unpaid] --> M2[partially_paid] --> M3[paid]
  end
  subgraph goods
    G1[unfulfilled] --> G2[partially_dispatched] --> G3[dispatched]
    G3 --> G4[partially_delivered] --> G5[delivered]
    G5 --> G6[partially_received] --> G7[received]
  end
```

"Fully paid, half shipped" is routine, and both halves have to be sayable at once.

---

## 7. What is not wired yet

| Gap | Where it bites |
|---|---|
| The counted quantity is not reported back to the vendor | The vendor dispatches into silence — they never learn what arrived |
| A receipt never reaches `completed` | It stays `verified` forever |
| Quarantine is not a state | Material is either nothing or sellable stock, with nothing in between |
| Stock carries no cost | On-hand quantity exists; on-hand value does not |
| Putaway has no location | `bins` now exist, but receiving still posts quantity with no place |
| Invoices | The third leg of a PO ↔ GRN ↔ invoice match is missing |

---

## 8. Keeping this file honest

Every state above is an enum in `src/shared/constants/constants.ts`, and every endpoint is
mounted in `src/routes/{customer,vendor}/index.ts`. When either changes, this page changes in the
same pull request — a diagram that lags the code is worse than no diagram, because people trust it.
