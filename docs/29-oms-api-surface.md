# 29 — OMS API surface

**Split out of** `docs/28-oms-dispatch-plan.md`, which holds the plan, the schema and the
decisions (D1–D21). This file holds only the wire contracts: the endpoints, their request and
response shapes, and the worked examples that go with them.

**Why the sections start at 12.** The numbering is inherited from `docs/28` on purpose. Every
`§12.x` reference in that document — and in the schema comments — keeps pointing at the same
thing it always did, and the examples below stay verifiable against the same anchors. Renumbering
to §1–§8 would have bought tidiness at the cost of rotting a dozen live references.

Section 13 (the build checklist) stays in `docs/28`.

---

## 12. API surface — the flow before implementation

**Status:** partly built. **C1, C2, C5, V1, V2, V3, V5, V6 and the shipment transition endpoint
ship today** and are marked `> **Built.**` in place — see §12.0 for the implementation list. C7, C8
and everything marked Phase 3b or D15 is still design only. Shapes may change for the unbuilt ones;
this section is what the frontend and backend agree on first.

### 12.0 What the frontend implements

**The build list, both portals.** Everything marked **Built** is live, registered in `/docs.json`,
and has a worked request/response example further down this file. Nothing else exists yet — do not
build against it.

All paths are prefixed `/api/v1` and carry `Authorization: Bearer <token>`. `{orgId}` is the
caller's own org. **Money is integer paise everywhere.**

#### Customer portal — 3 live, 2 to come

| # | Method | Path | Returns | Status |
|---|---|---|---|---|
| C1 | GET | `/customer/orgs/{orgId}/orders` | `OrderList` | **Built** |
| C2 | GET | `/customer/orgs/{orgId}/orders/{orderId}` | `OrderFulfilmentDetail` | **Built** |
| C5 | GET | `/customer/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}` | `ShipmentDetail` | **Built** |
| C7 | POST | `/customer/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/receive` | `ShipmentDetail` | **Not built** |
| C8 | POST | `/customer/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/issues` | — | **Not built** |

C1 filters: `status`, `paymentStatus`, `fulfilmentStatus`, `projectId`, `sellerOrgId`, `search`,
`limit`, `offset`. **`?projectId=` is why there is no "orders on this project" endpoint.**

#### Vendor portal — 6 live

| # | Method | Path | Body → Returns | Status |
|---|---|---|---|---|
| V1 | GET | `/vendor/orgs/{orgId}/orders` | → `OrderList` | **Built** |
| V2 | GET | `/vendor/orgs/{orgId}/orders/{orderId}` | → `OrderFulfilmentDetail` | **Built** |
| V3 | POST | `/vendor/orgs/{orgId}/orders/{orderId}/shipments` | `CreateShipmentRequest` → `ShipmentDetail` (**201**) | **Built** |
| V5 | GET | `/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}` | → `ShipmentDetail` | **Built** |
| V6 | PATCH | `/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}` | `UpdateShipmentRequest` → `ShipmentDetail` | **Built** |
| V7·V8·V11·V12·V13 | POST | `/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/transition` | `ShipmentTransitionRequest` → `ShipmentDetail` | **Built** |

V1 takes the same filters as C1 with the counterparty reversed (`buyerOrgId` instead of
`sellerOrgId`). There is **no flat `/shipments` list on either portal** — a consignment is always
reached through the order that owns it.

#### The one rule worth reading twice

**Render from `allowedActions`, never from `status`.** Every order and shipment response carries the
list of what *this caller* may do next, and on the vendor side it is derived from the same state
table the transition endpoint validates against — so every action named will be accepted, and
anything absent would be refused. For the transition endpoint the string is posted straight back:

```
POST …/shipments/{shipmentId}/transition   { "action": "dispatch", "carrier": …, "trackingNumber": … }
```

There is **no client-side state machine to write.** Do not map action names to URLs, and do not
infer buttons from `status` — a `dispatched` consignment offers `deliver` and `return`, but only
until someone else moves it.

| Where | Vocabulary |
|---|---|
| Order (`OrderFulfilmentDetail.allowedActions`) | `create_shipment` — vendor only, and only while the order is `open` **and** some line still has `remainingQty > 0` |
| Shipment, vendor | `edit` · `ready` · `dispatch` · `deliver` · `return` · `cancel` |
| Shipment, customer | `receive` · `report_issue` · `pay_installment` — **the first two are not built yet** |

#### Components to generate types from

`OrderList`, `OrderSummary`, `OrderFulfilmentDetail`, `OrderLineFulfilment`, `OrderValueSummary`,
`OrderInstallmentView`, `OrderPaymentView`, `ShipmentSummary`, `ShipmentDetail`, `ShipmentItem`,
`ShipmentEvent`, `AddressSnapshot`, and for writes `CreateShipmentRequest`, `CreateShipmentItem`,
`UpdateShipmentRequest`, `ShipmentTransitionRequest`, `ShipmentAddressInput`,
`ShipmentPackagesInput`, `EWayBillInput`.

⚠️ **`Address` and `AddressList` belong to the billing/address feature, not to orders.** The order
plane uses `AddressSnapshot` (read) and `ShipmentAddressInput` (write).

#### Five behaviours that look like bugs and are not

1. **A draft shipment reduces `remainingQty`** though nothing has left the building. The quantity is
   spoken for; two people planning at once must not both be told it is free.
2. **`shipmentList` can be longer than `shipments.total`.** The list is history and keeps cancelled
   and returned consignments; the counts describe what is in flight.
3. **`receivedQty` / `acceptedQty` / `rejectedQty` are `null`, not `0`, until inspection.** Null
   means "not yet inspected", which is not "nothing accepted".
4. **`coverageShortfall` is `0` under `on_delivery`** however far the money is behind — it is the
   gate's shortfall, and under that rule nothing is being withheld.
5. **`documents` is always `[]`** in v1 (D15), and `trackingStatus` moves independently of `status`.

#### Error codes worth handling by name

`ORDER_NOT_OPEN` · `ORDER_ITEM_NOT_FOUND` · `SHIPMENT_OVER_ALLOCATED` (carries
`details.lines[] = { orderItemId, requested, remaining }` for **every** offending line) ·
`SHIPMENT_NOT_EDITABLE` · `INVALID_SHIPMENT_TRANSITION` · `PACKAGES_REQUIRED` ·
`ORDER_ON_HOLD` · `SHIPMENT_NOT_COVERED` (carries `details = { amountPaid, dispatchedValue,
shortfall, nextInstallmentId }`, so the screen can say what to pay next).

Envelope is always `{ "error": { "message", "code", "details"? }, "requestId" }`.

---

### 12.1 Conventions

| Topic | Rule |
|---|---|
| Base paths | Vendor `/api/v1/vendor/orgs/{orgId}` — `{orgId}` is the **seller** (`orders.seller_org_id`). Customer `/api/v1/customer/orgs/{orgId}` — `{orgId}` is the **buyer** (`orders.org_id`). A shipment is reachable only by those two orgs. |
| Order reads are new | Before this work the only order view was `GET /customer/orgs/{orgId}/payments/project/{projectId}` (per-vendor order summaries + receipts), and vendors had no order read at all. C1/C2 and V1/V2 now cover both sides; the payments view is unchanged and still owns the money plane. |
| Transitions | **ONE** `POST …/shipments/{shipmentId}/transition` endpoint carrying `action` ∈ `ready` · `dispatch` · `deliver` · `return` · `cancel` (D19) — deliberately *unlike* PO/PI's path-per-action, and a reversal of what this row said first. The server already names the actions in `allowedActions`, so the client posts one back rather than mapping names to URLs. Each action has its own body and gate, locks the shipment row, and writes its `shipment_events` row and the recomputed `orders.fulfilment_status` in the same transaction. A wrong-state call is `409 INVALID_SHIPMENT_TRANSITION` with `details: { from, to }`. |
| Two statuses | `status` is the **lifecycle** (docs/28 §6) — who may act next. `trackingStatus` is the **latest carrier milestone** (§12.3) — where the box is. A `dispatched` shipment moves through `picked_up → in_transit → out_for_delivery` without its lifecycle changing. |
| Money | Integer **paise**, as on `orders` and `order_items`. `currency` alongside. |
| Quantities | Integers, in the order line's `unit`. |
| Time | ISO 8601 UTC strings. |
| Lists | `{ <things>: [...], pagination: { total, limit, offset } }`, `limit` ≤ 100. |
| Errors | The shared envelope `{ error: { message, code, details? }, requestId }`. |
| Allowed actions | Every shipment and order response carries `allowedActions` for the **caller's** side, so the UI renders buttons from the server rather than re-deriving the state machine. The vendor vocabulary is *derived from the same state table the transition endpoint validates against*, so every action advertised is one the server will accept — and the string is posted straight back as `action`. It never contains `attach_document` (D15) because nothing implements it. `update_tracking` (V9) and `add_event` (V10) are advertised while `dispatched`, and each has its own path (`PATCH …/tracking`, `POST …/events`) rather than being an `action`. |
| Files | **Next phase (docs/28 D15).** The design: uploaded through the existing upload route, then attached (V14), and downloaded through the existing documents detail route, which the attach shares to the buyer (`document_shares`). In v1 there is no `shipment_documents` table, so `documents` comes back empty and files reach the customer as ordinary project document shares. |
| Payments | Unchanged (D11). The customer pays their own schedule through the existing `POST /customer/orgs/{orgId}/payments/installments/{installmentId}/pay` + `/verify`; a shipment never creates an installment. Under `before_dispatch`, dispatch is gated by paid value covering dispatched value (docs/28 §7.1). |

### 12.2 End-to-end flow

| # | Who | Call | What it leaves behind |
|---|---|---|---|
| 1 | Vendor | `GET /orders?fulfilmentStatus=unfulfilled` (V1) | The orders still owing goods |
| 2 | Vendor | `GET /orders/{orderId}` (V2) | `remainingQty` per line — what may still be allocated |
| 3 | Vendor | `POST /orders/{orderId}/shipments` (V3) | Shipment `draft`, quantity allocated under the docs/28 §5.7 lock. No installment is created (D11) |
| 4 | Vendor | ~~`POST /orders/{orderId}/shipments/{id}/documents` (V14)~~ | Packing list and CoC attached, shared to the buyer — **next phase (docs/28 D15)**; v1 shares them on the project instead |
| 5 | Vendor | `POST /orders/{orderId}/shipments/{id}/transition` `{"action":"ready"}` | `ready_to_dispatch`, packages recorded |
| 6 | Customer | `POST /payments/installments/{id}/pay` + `/verify` (existing) | **Only under `before_dispatch`, and only while paid value is behind what is about to go out** — the customer pays the next row of their own schedule |
| 7 | Vendor | `POST /orders/{orderId}/shipments/{id}/transition` `{"action":"dispatch"}` | `dispatched`, `trackingStatus: picked_up`, carrier + AWB recorded, e-way bill recorded when sent |
| 8 | Carrier | `POST /webhooks/carriers/{provider}` (§12.6) | Scans arrive as `shipment_events`, `trackingStatus` follows the newest |
| 8b | Vendor | `POST /orders/{orderId}/shipments/{id}/events` (V10) — **Phase 3b, not built** | The same, by hand, when the carrier has no feed |
| 9 | Customer | `GET /orders/{orderId}/shipments/{id}` (C5) | The consignment, timeline included — re-read to refresh |
| 10 | Carrier or vendor | `delivered` scan, or `…/transition` `{"action":"deliver"}` | `delivered`; the receiver's name rides the `delivered` event description (no POD attachment until D15) |
| 11 | Customer | `POST /orders/{orderId}/shipments/{id}/receive` (C7) — **not built yet** | `received`, accepted / rejected quantity per line, accepted stock posted to inventory |
| 12 | Customer | `POST /payments/installments/{id}/pay` + `/verify` | The schedule continues on its own dates until the order is fully paid |
| 13 | — | every transition above | `orders.fulfilment_status` recomputed from the order's shipments in the same transaction (D20 — derived, never set by a caller); the order closes once fully paid and **received** |

Back to step 3 while any line still has `remainingQty`; each pass is one more shipment.

### 12.3 Shared response types

```ts
type Money = number; // integer paise

type OrderLifecycle = 'draft' | 'open' | 'closed' | 'cancelled' | 'expired';
type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid';
type FulfilmentStatus =
  | 'unfulfilled' | 'partially_dispatched' | 'dispatched'
  | 'partially_delivered' | 'delivered' | 'partially_received' | 'received';

type ReleaseRule = 'on_delivery' | 'before_dispatch'; // docs/28 §7.1, frozen on the order at checkout

type ShipmentStatus = // lifecycle, docs/28 §6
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
  id: string; orderNumber: string; projectId: string;
  projectName: string | null;  // coalesced across the four project detail tables — the
                               // `projects` supertype has no name of its own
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

interface OrderPaymentView { // where money stands against goods — what the gate reads (docs/28 §7.1)
  releaseRule: ReleaseRule;
  amountPaid: Money;
  dispatchedValue: Money;
  coverageShortfall: Money; // > 0 blocks the next dispatch under `before_dispatch`
}

interface OrderFulfilmentDetail extends OrderSummary {
  defaultShipTo: Address | null;   // delivery address agreed on the PO, frozen at checkout
  defaultShipFrom: Address | null; // seller's default shipping, else registered, address (live); both sides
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
  events: ShipmentEvent[];                                   // newest first, newest 50 only
  documents: { documentId: string; kind: ShipmentDocumentKind; filename: string; attachedAt: string }[];
                                                               // always [] in v1 — docs/28 D15;
                                                               // ShipmentDocumentKind lands with it
  orderPayment: OrderPaymentView;                            // order-level money vs goods (D11)
  allowedActions: string[];                                  // for the caller's side, §12.1
}
```

### 12.4 Vendor side

Base `/api/v1/vendor/orgs/{orgId}` — the vendor org is the order's seller. Any vendor member reads;
writes are open to any vendor member in v1, each recorded with its actor (docs/28 §5.2).

| # | Method | Path | Purpose | Phase |
|---|---|---|---|---|
| V1 | GET | `/orders` | Sales orders to fulfil, with payment and fulfilment status | **Built** |
| V2 | GET | `/orders/{orderId}` | One order: per-line remaining quantity, shipments, installments | **Built** |
| V3 | POST | `/orders/{orderId}/shipments` | Create a draft shipment and allocate quantity | **Built** |
| ~~V4~~ | — | — | **Dropped** — V2 already carries `shipmentList` | — |
| V5 | GET | `/orders/{orderId}/shipments/{shipmentId}` | One shipment with items, timeline, and the order's money position (`documents` is always `[]` in v1) | **Built** |
| V6 | PATCH | `/orders/{orderId}/shipments/{shipmentId}` | Edit a draft or ready shipment — items, addresses, packages | **Built** |
| V7 | POST | `/orders/{orderId}/shipments/{shipmentId}/transition` `{"action":"ready"}` | `draft → ready_to_dispatch` | **Built** (D19) |
| V8 | POST | `…/transition` `{"action":"dispatch"}` | `ready_to_dispatch → dispatched` — carrier, AWB, e-way bill when sent | **Built** (D19) |
| V9 | PATCH | `/orders/{orderId}/shipments/{shipmentId}/tracking` | Correct carrier / AWB / e-way bill / ETA after dispatch | **Built** |
| V10 | POST | `/orders/{orderId}/shipments/{shipmentId}/events` | Record a tracking milestone by hand | **Built** |
| V11 | POST | `…/transition` `{"action":"deliver"}` | `dispatched → delivered` (proof of delivery deferred, D15) | **Built** (D19) |
| V12 | POST | `…/transition` `{"action":"return"}` | `dispatched → returned` — undeliverable, allocation released | **Built** (D19) |
| V13 | POST | `…/transition` `{"action":"cancel"}` | `draft / ready_to_dispatch → cancelled`, allocation released | **Built** (D19) |
| V14 | POST | `/shipments/{shipmentId}/documents` | Attach an uploaded file; shares it to the buyer | **next phase (D15)** |
| V15 | DELETE | `/shipments/{shipmentId}/documents/{documentId}` | Detach before receipt; revokes the buyer's share | **next phase (D15)** |
| V16 | POST | `/orders/{orderId}/shipments/{shipmentId}/tracking/refresh` | Pull the latest scans from the carrier now | 3b (D8) |

#### V1 `GET /orders`

> **Built.** Same response shape as C1 — one document read from the selling end.

Query: `status`, `paymentStatus`, `fulfilmentStatus`, `projectId`, `buyerOrgId`, `search` (order
number), `limit`, `offset`.

`buyerOrgId` is the exact mirror of C1's `sellerOrgId`: the counterparty filter. **Neither can
widen scope** — the caller's own side is fixed from their membership, so this tree always matches
on `seller_org_id` and the customer tree on `org_id`, whatever the query says.

That pairing is also why `orders` needs no `portal_type` column to be safe on both trees, unlike
the project tables (docs/14 D6): a two-faced org matches its sales here and its purchases there,
so the same row can never surface on both.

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

> **Built.** Byte-identical to C2 apart from `allowedActions` — verified against both live orders,
> where the two sides returned the same document character for character.

The screen a vendor plans shipments from: `remainingQty` is what V3 may still allocate.

**`allowedActions` is gated, and the example below is the unconditional case.** The implementation
returns `["create_shipment"]` only while the order is `open` **and** some line still has
`remainingQty > 0`; otherwise `[]`. The published example happens to satisfy both (the order is
`open`, with 400 and 2000 remaining on two lines), so it reads the same — but an order whose every
unit is allocated returns `[]` rather than advertising an action V3 would refuse with
`SHIPMENT_OVER_ALLOCATED`. Sending actions from the server is only useful if they are actions the
server will actually accept.

A held order still offers it: a hold refuses **dispatch**, not planning (docs/28 §3.3).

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
  "defaultShipTo": {
    "name": "Stores — Receiving", "company": "adg", "line1": "Plot 42, Sector 5, IMT Manesar",
    "line2": null, "city": "Gurugram", "state": "Haryana", "stateCode": "06",
    "pincode": "122052", "country": "IN", "phone": "+91-9810000000"
  },
  "defaultShipFrom": {
    "name": "Dispatch desk", "company": "Arrow Components India", "line1": "Unit 12, Peenya Industrial Area",
    "line2": null, "city": "Bengaluru", "state": "Karnataka", "stateCode": "29",
    "pincode": "560058", "country": "IN", "phone": "+91-8040000000"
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

The two schedules read separately (docs/28 §7.1). **Money:** the customer chose 30/70, so the schedule is
two rows summing to the order total — 6882000 + 16058000 = 22940000 — of which the first is paid.
**Goods:** shipment 1 carries 600 × 18500 + 20000 × 42 = 11940000 of value, which is what
`value.dispatched` reports. Nothing was carved, and no installment mentions a shipment. Had the
release rule been `before_dispatch`, that dispatch would have needed `amountPaid ≥ 11940000` —
6882000 was not enough, and the vendor would have waited for installment 2.

#### V3 `POST /orders/{orderId}/shipments`

> **Built.** The lock was verified against two concurrent connections, not just by arithmetic.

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
  "shipTo": { "name": "Priya Nair", "company": "Rover Labs", "line1": "12 MG Road",
    "city": "Bengaluru", "state": "Karnataka", "stateCode": "29", "pincode": "560001",
    "country": "IN", "phone": "+91 98450 12345" },
  "shipFrom": { "name": "Dispatch desk", "company": "Elecbits", "line1": "Plot 7, Electronic City Phase 1",
    "city": "Bengaluru", "state": "Karnataka", "stateCode": "29", "pincode": "560100",
    "country": "IN", "phone": "+91 80 4000 1234" },
  "note": "Balance of the STM32s ships when the second lot clears QC."
}
```

- **`shipTo` and `shipFrom` are both required** and the server defaults neither. A missing or null one
  is a `400` validation error.
  - `shipTo`: the frontend prefills it from the order detail's `defaultShipTo` (V2) and sends back what the
    vendor confirmed, or a different address. Earlier this copied `orders.shipping_snapshot` when
    omitted; that fallback was removed so the frozen address is always one a person on the vendor side saw.
  - `shipFrom`: the frontend prefills it from V2's `defaultShipFrom` — the seller org's default `shipping`
    address, else its `registered` one, read live. No address type means "dispatch origin" yet
    (`ADDRESS_TYPES` is `registered` / `shipping` only), so that is the nearest recorded address, and it is
    `null` when the vendor has neither. Earlier `shipFrom` was optional and stayed null until
    the vendor packed. `ship_from_snapshot` is still nullable in the database, for consignments drafted
    before this change.
- Locks the order row **and** its affected lines (the lines by ascending id, so two creates whose line
  sets overlap cannot deadlock), re-checks the order is still `open` under that lock, sums docs/28 §5.7,
  and only then writes the shipment, its allocations and a `created` event. The status re-check
  duplicates the service's on purpose: one answers the caller in context, the other closes the race.
  No installment is created (D11), and `fulfilment_status` does not move — a draft has shipped nothing.
- `201` → `ShipmentDetail` with `status: "draft"`, `trackingStatus: "not_dispatched"`,
  `allowedActions: ["edit", "ready", "cancel"]` — **not** `attach_document`, which is deferred (D15) and
  which V5 already excludes. The body is byte-identical to a subsequent GET because it *is* that read.

| Status | `error.code` | When |
|---|---|---|
| 400 | `Bad Request` | Body invalid — missing `shipTo` or `shipFrom`, empty `items`, `quantity` ≤ 0, a line twice |
| 404 | `ORDER_NOT_FOUND` | Not an order this vendor sells |
| 404 | `ORDER_ITEM_NOT_FOUND` | An `orderItemId` not on this order |
| 409 | `ORDER_NOT_OPEN` | Order is draft, closed, cancelled or expired |
| 403 | `Forbidden` | The caller's membership puts them on the buyer's side of this order |
| 409 | `SHIPMENT_OVER_ALLOCATED` | A line would exceed what is left — `details.lines` lists **every** offending line, not just the first |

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

#### ~~V4~~ — there is no flat dispatch inbox

**Dropped**, for the same reason C4 was. A vendor reaches a consignment by opening the order it
belongs to, and V2 already returns `shipmentList` for that order — a second, cross-order list would
be a parallel way to reach the same rows, with its own filters to keep in step. It comes back as its
own endpoint the day a cross-order dispatch dashboard is actually designed, not before.

The original contract, kept for that day:

Query: `status`, `trackingStatus`, `orderId`, `projectId`, `search` (shipment number / AWB), `limit`, `offset`.
→ `{ "shipments": ShipmentSummary[], "pagination": {…} }`, newest first — the same item shape as
`shipmentList` in V2.

#### V5 `GET /orders/{orderId}/shipments/{shipmentId}` → `ShipmentDetail`

> **Built.** Nested under the order, mirroring C5 — dropping V4 removed the only reason for a flat
> path. Full example under C5.

The same document the customer sees, with the vendor's `allowedActions`:

| Status | Vendor may |
|---|---|
| `draft` | `edit`, `ready`, `cancel` |
| `ready_to_dispatch` | `edit`, `dispatch`, `cancel` |
| `dispatched` | `deliver`, `return` |
| `delivered` · `received` · `returned` · `cancelled` | — |

Each is an `action` the transition endpoint (D19) accepts at that status, so the client posts the
name back rather than mapping names to URLs.

**`attach_document` is absent** (deferred, D15).
`update_tracking` (V9) and `add_event` (V10) appear while `dispatched`. An action list earns its keep only if every entry is one the server will accept — the
same reason `create_shipment` is gated on V2.

#### V6 `PATCH /orders/{orderId}/shipments/{shipmentId}`

> **Built.** Nested under the order, as V3 and V5 are — a consignment is never addressed without it.

Body — every field optional: `items` (whole replacement, same shape as V3), `shipTo`, `shipFrom`,
`packages`, `note`. Allowed in `draft` and `ready_to_dispatch`; the allocation is re-derived under
the docs/28 §5.7 lock. `200` → `ShipmentDetail`, event `updated`.
`409 SHIPMENT_NOT_EDITABLE` once dispatched; `409 SHIPMENT_OVER_ALLOCATED` as V3.

**Absent ≠ null.** A field left out is untouched; a field sent as `null` is cleared. `shipTo` and `shipFrom`
are the exception — they may be replaced but never cleared, because both are required when the
consignment is created. An empty
body is `400`: it would write an `updated` event saying nothing changed.

**Re-sending the same `items` is a no-op, not a doubling.** The ceiling is re-derived with this
consignment's OWN rows excluded, so an edit is measured against what every OTHER live consignment
has taken. Without that exclusion the most ordinary edit there is — fix a date code, leave the
quantity alone — would be refused as over-allocation.

> **Built as ONE endpoint (D19):** `POST /orders/{orderId}/shipments/{shipmentId}/transition`, with
> `action` ∈ `ready` · `dispatch` · `deliver` · `return` · `cancel`. The five sections below remain
> the per-action bodies and failure modes — only the path changed. The action vocabulary in
> `allowedActions` is now **derived from the same state table** the endpoint validates against, so
> an advertised action is always one the server accepts.
>
> Two corrections made while building, where the contract asked for something the schema cannot do:
>
> - **`E_WAY_BILL_REQUIRED` is not enforced.** It compares the consignment value against "the
>   configured e-way bill threshold", which is §12.8 open point #4 and exists in no config. The bill
>   is recorded when sent and never demanded — inventing a threshold would refuse real dispatches at
>   a number nobody agreed. This returns when #4 is settled.
> - **V11's `receivedByName` has no column,** and `proofOfDeliveryDocumentId` is deferred with D15.
>   `shipments.received_by_membership_id` is the CUSTOMER's inspector at C7 — a different person, at
>   a different step. The name is carried on the `delivered` event's description instead, which is
>   where a timeline actually shows it.
>
> `orders.fulfilment_status` is recomputed from the order's consignments in the same transaction as
> every transition (D20).

#### V7 — `action: "ready"`

```json
{ "packages": { "count": 2, "totalWeightKg": 14.5, "boxes": [
  { "lengthCm": 40, "widthCm": 30, "heightCm": 25, "weightKg": 8.0 },
  { "lengthCm": 35, "widthCm": 30, "heightCm": 20, "weightKg": 6.5 } ] } }
```

`packages` is required unless already set by V6. `200` → `ShipmentDetail`, `status:
"ready_to_dispatch"`, `readyAt` set, event `ready`.

#### V8 — `action: "dispatch"`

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
| ~~400~~ | ~~`E_WAY_BILL_REQUIRED`~~ | **Not enforced.** The threshold is §12.8 open point #4 and exists in no config — refusing a dispatch against a number nobody agreed would block real shipments. The bill is recorded when sent, never demanded. Returns when #4 is settled |
| 409 | `SHIPMENT_NOT_COVERED` | Release rule `before_dispatch` and paid value does not cover what would be dispatched — `details: { amountPaid, dispatchedValue, shortfall, nextInstallmentId }` |
| 409 | `INVALID_SHIPMENT_TRANSITION` | Not `ready_to_dispatch` |
| 400 | `TRANSITION_TIME_IN_FUTURE` | `dispatchedAt` more than 5 minutes ahead of the server clock (the allowance for device skew) |
| 400 | `Bad Request` | `eWayBill` sent without `validUntil` — the pair is required together |
| 400 | `Bad Request` | `trackingUrl` that is not an `http` / `https` link — both portals render it as a clickable link |

**The three transition timestamps** — `dispatchedAt` (V8), `deliveredAt` (V11), `returnedAt` (V12) — are
optional: omitted **or null**, the server uses its own clock. **Local time with an offset
(`2026-09-16T15:56:00+05:30`) and UTC (`…Z`) are both accepted** — the columns are `timestamptz`, so both
store the same instant and every response comes back in UTC — while a string carrying no zone is refused.
The same holds for `occurredAt` (V10), `expectedDeliveryAt` and `eWayBill.validUntil`. Sent, they mean "this already happened", so
two rules apply to all three: not more than 5 minutes ahead of the server clock
(`TRANSITION_TIME_IN_FUTURE`), and — for deliver and return — not earlier than the shipment's recorded
`dispatchedAt` (`TRANSITION_BEFORE_DISPATCH`, whose `details` carry `dispatchedAt` and `given`).

**The 5 minutes cuts both ways**, because a device clock and a minutes-only picker are both routinely out by
that much: ahead of the server it is a refusal, and within 5 minutes *before* the dispatch the value is taken
as "just now" and stored as the dispatch time rather than refused — so a milestone or delivery recorded in
the same minute as the dispatch is accepted and the timeline stays in order. The same rule governs V10's
`occurredAt`. Both are checked under the same row lock that performs the transition.

#### V9 `PATCH /orders/{orderId}/shipments/{shipmentId}/tracking`

> **Built.** Corrects the details `dispatch` locked: a mistyped AWB, an e-way bill generated after the truck
> left, a courier hand-over, a new ETA.

```json
{ "trackingNumber": "12354", "expectedDeliveryAt": "2026-09-17T12:30:00.000Z",
  "eWayBill": { "number": "321012345678", "validUntil": "2026-09-18T18:29:59.000Z" } }
```

- Body: any of `carrier`, `trackingNumber`, `trackingUrl` (**`http` / `https` only**), `eWayBill` (`number` **and** `validUntil`, both
  required together — correcting a number can no longer drop the validity; `null` removes the bill),
  `expectedDeliveryAt`. **Absent ≠ null**: a field left out is untouched; `trackingUrl`, `eWayBill` and
  `expectedDeliveryAt` sent as `null` are cleared. `carrier` and `trackingNumber` can be replaced, never
  cleared (dispatch requires them). An empty body is `400`.
- Only while `dispatched`; the vendor's `allowedActions` carries `update_tracking` exactly then.
- Only values that **differ** are written. One `tracking_updated` event lists each as old → new, e.g.
  `Carrier details corrected — AWB 12345 → 12354; ETA 2026-09-15 12:30 UTC → 2026-09-17 12:30 UTC`, with
  the vendor member as actor. If nothing differs, nothing is written (no event).
- Addresses and items are not editable here: they are on the AWB, e-way bill and invoice, so changing them
  after dispatch is a `return` plus a new consignment.
- `status`, `trackingStatus` and `fulfilmentStatus` do not change. `200` → `ShipmentDetail`.

| Status | `error.code` | When |
|---|---|---|
| 400 | `Bad Request` | Body invalid or empty |
| 403 | `Forbidden` | Caller is on the buyer's side |
| 404 | `Not Found` | Shipment not on this order, or not this vendor's |
| 409 | `SHIPMENT_NOT_IN_TRANSIT` | Shipment is not `dispatched` |

#### V10 `POST /orders/{orderId}/shipments/{shipmentId}/events`

> **Built.** With no carrier partner, this is the only way `trackingStatus` moves between dispatch and
> delivery.

```json
{ "code": "out_for_delivery", "description": "With delivery associate, ETA before 6 pm", "location": "Manesar DC, HR", "occurredAt": "2026-09-15T04:05:00.000Z" }
```

- `code`* ∈ `in_transit · out_for_delivery · delivery_attempted · delayed · exception · note`. Every code
  except `note` moves `trackingStatus` to the same value; `note` only adds to the timeline.
  - `picked_up` is not accepted: the `dispatch` transition sets it.
  - `delivered` / `returned_to_origin` are not accepted: they go through the `deliver` / `return`
    transitions, which also move the lifecycle.
- `description` is optional (defaults to a label such as "In transit") except for `note`, where it is
  required. `location` is free text. `occurredAt` defaults to now.
- Only while `dispatched`; the vendor's `allowedActions` carries `add_event` exactly then.
- **`trackingStatus` follows the newest `occurredAt`**, compared with the dispatch and earlier milestones
  (ties go to the new entry), so a late-entered older milestone joins the timeline without moving the
  status back.
- The lifecycle `status` and the order's `fulfilmentStatus` do not change. `last_tracked_at` is untouched
  (it is for carrier feeds).
- `201` → `ShipmentDetail` — the event is on `events`, the new `trackingStatus` on the shipment. (An
  earlier draft returned `{ event, trackingStatus }`; the full document keeps it identical to reading it
  back, like every other shipment write.)

| Status | `error.code` | When |
|---|---|---|
| 400 | `Bad Request` | Body invalid — unknown `code`, bad `occurredAt` |
| 400 | `NOTE_DESCRIPTION_REQUIRED` | `code: note` without a `description` |
| 400 | `EVENT_BEFORE_DISPATCH` | `occurredAt` more than 5 minutes earlier than the shipment's `dispatchedAt`; within those 5 minutes it is clamped to the dispatch time, not refused |
| 400 | `EVENT_IN_FUTURE` | `occurredAt` more than 5 minutes ahead of the server clock |
| 403 | `Forbidden` | Caller is on the buyer's side |
| 404 | `Not Found` | Shipment not on this order, or not this vendor's |
| 409 | `SHIPMENT_NOT_IN_TRANSIT` | Shipment is not `dispatched` |

#### V11 — `action: "deliver"`

```json
{ "deliveredAt": "2026-09-15T09:42:00.000Z", "receivedByName": "S. Yadav (stores)", "proofOfDeliveryDocumentId": "b3d5f7a9-1c2e-4f6b-8d0a-2c4e6f8a0b17" }
```

`200` → `ShipmentDetail`, `status: "delivered"`, `trackingStatus: "delivered"`. The POD document, if
given, **is ignored today** — `proofOfDeliveryDocumentId` is deferred with `shipment_documents`
(D15), and `receivedByName` has no column, so it rides the `delivered` event's description instead.
The body above shows the shape for when D15 lands. A carrier `delivered` scan (§12.6)
does the same without this call, and records no actor: the stored `delivered_by_membership_id`
stays null and the event's `source` is `carrier`, whereas this endpoint writes the vendor member
who clicked it. The customer's schedule is unaffected — it runs on its own dates.

#### V12 — `action: "return"`

`{ "reason": "Consignee premises closed — 3 attempts", "returnedAt": "2026-09-18T07:00:00.000Z" }` →
`status: "returned"`, `trackingStatus: "returned_to_origin"`. Its quantity returns to `remainingQty`
so it can ship again, and `value.dispatched` drops by that shipment's value.

#### V13 — `action: "cancel"`

`{ "reason": "Lot failed incoming QC" }` → `status: "cancelled"`. Only before dispatch. Allocation
released; the installment schedule is untouched (D11).

> **V14 and V15 are deferred to the next phase (docs/28 D15).** `shipment_documents` is not in the
> first migration, so neither endpoint is built in v1. The contracts below stand for when it lands.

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
(C7) and reporting an issue (C8) are open to any member in v1, each recorded with its actor —
**though neither endpoint is built yet.**

| # | Method | Path | Purpose | Phase |
|---|---|---|---|---|
| C1 | GET | `/orders` | Purchase orders, with payment and fulfilment status | **Built** |
| C2 | GET | `/orders/{orderId}` | One order: per-line delivered / accepted quantity, shipments, installments | **Built** |
| C5 | GET | `/orders/{orderId}/shipments/{shipmentId}` | One shipment with items, timeline, and where the order's money stands (`documents` is always `[]` in v1) | **Built** |
| C7 | POST | `/orders/{orderId}/shipments/{shipmentId}/receive` | `delivered → received` with accepted / rejected quantity | 3 (#11) |
| C8 | POST | `/orders/{orderId}/shipments/{shipmentId}/issues` | Report a problem — not received, damaged, wrong items | 3 |
| — | POST | `/payments/installments/{installmentId}/pay` + `/verify` | Pay the next row of the order's own schedule | existing |
| — | GET | `/documents/{documentId}` | Download a shipment document shared by the vendor | existing |

#### C1 `GET /orders`

Query: `status`, `paymentStatus`, `fulfilmentStatus`, `projectId`, `sellerOrgId`, `search`, `limit`, `offset`.

> **Built.** The example below was captured from the implementation, not written by hand — every
> field name, null and type is what the endpoint actually returns. Only the identifiers and names
> are swapped for this document's running example, so C1, C2 and C5 describe one order.

```json
{
  "orders": [
    {
      "id": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
      "orderNumber": "ORD/2026-27/0002",
      "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
      "projectName": "Sensor node v2 — pilot run",
      "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
      "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
      "status": "open",
      "paymentStatus": "unpaid",
      "fulfilmentStatus": "unfulfilled",
      "currency": "INR",
      "totalAmount": 18998000,
      "amountPaid": 0,
      "lineCount": 1,
      "shipments": { "total": 2, "inTransit": 1, "delivered": 0, "received": 0 },
      "createdAt": "2026-09-12T08:12:09.757Z"
    }
  ],
  "pagination": { "total": 1, "limit": 20, "offset": 0 }
}
```

`projectName` is **nullable**: the `projects` supertype has no name of its own, so it is coalesced
across the four detail tables (box build stores it as `project_name`, not `name`).

**There is no separate "orders on this project" endpoint**: that is `?projectId=`, for the same
reason there is no per-project shipments endpoint (C3).

**Open — overlap with the existing payments summary.** `GET /customer/orgs/{orgId}/payments/project/{projectId}`
already returns this project's orders grouped by vendor, with each order's installments, payments and
the project's receipts. C1 with `projectId` now answers the *listing* half of that question, and
answers it with the fulfilment axes the payments endpoint has never carried. Two endpoints returning
overlapping order data will drift. The likely split — to settle before the customer screens are
built, not after — is that the payments endpoint keeps what is genuinely money (installments,
payments, receipts) and stops being a way to list orders, while C1 and C2 own orders and their
fulfilment. Nothing is changed here yet; today both exist.

#### C2 `GET /orders/{orderId}` → `OrderFulfilmentDetail`

The same document as V2, with `allowedActions: []` (a customer does not create shipments). A
multi-vendor component sourcing project has one order per vendor, so the project screen reads C1
filtered by `projectId`, then drills into C2 per vendor — whose `shipmentList` is that order's
consignments, so no separate shipments call is needed at any step.

> **Built.** Captured from the implementation with two consignments against one 350-unit line — one
> `dispatched`, one still `draft` — because an order with nothing shipped demonstrates none of the
> derived quantities. Identifiers and names are this document's running example.

```json
{
  "id": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
  "orderNumber": "ORD/2026-27/0002",
  "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
  "projectName": "Sensor node v2 — pilot run",
  "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
  "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
  "status": "open",
  "paymentStatus": "unpaid",
  "fulfilmentStatus": "unfulfilled",
  "currency": "INR",
  "totalAmount": 18998000,
  "amountPaid": 0,
  "lineCount": 1,
  "shipments": { "total": 2, "inTransit": 1, "delivered": 0, "received": 0 },
  "createdAt": "2026-09-12T08:12:09.757Z",
  "defaultShipTo": {
    "name": "Stores — Receiving", "company": "adg", "line1": "Plot 42, Sector 5, IMT Manesar",
    "line2": null, "city": "Gurugram", "state": "Haryana", "stateCode": "06",
    "pincode": "122052", "country": "IN", "phone": "+91-9810000000"
  },
  "defaultShipFrom": null,
  "releaseRule": "on_delivery",
  "value": { "dispatched": 5428000, "delivered": 0, "accepted": 0, "rejected": 0 },
  "lines": [
    {
      "orderItemId": "169e79cb-db31-42db-b1b2-6199c37781f2",
      "name": "Sensor node v2 — pilot run",
      "description": "Dual-band gateway for equipment telemetry: Ethernet + cellular failover, DIN-rail enclosure.",
      "unit": "NoS",
      "unitAmount": 54280,
      "orderedQty": 350,
      "cancelledQty": 0,
      "allocatedQty": 150,
      "dispatchedQty": 100,
      "deliveredQty": 0,
      "acceptedQty": 0,
      "rejectedQty": 0,
      "remainingQty": 200
    }
  ],
  "shipmentList": [
    {
      "id": "c2d1f479-88e6-46fd-8c40-d42b18f5c98d",
      "shipmentNumber": "SHP/2026-27/0001",
      "orderId": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
      "orderNumber": "ORD/2026-27/0002",
      "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
      "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
      "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
      "status": "dispatched",
      "trackingStatus": "in_transit",
      "carrier": "Delhivery",
      "trackingNumber": "1234567890123",
      "trackingUrl": "https://www.delhivery.com/track/package/1234567890123",
      "itemCount": 1,
      "totalQty": 100,
      "value": 5428000,
      "currency": "INR",
      "expectedDeliveryAt": "2026-09-14T13:22:48.964Z",
      "dispatchedAt": "2026-09-11T13:22:48.964Z",
      "deliveredAt": null,
      "receivedAt": null,
      "lastEvent": { "code": "in_transit", "description": "Arrived at hub", "location": "Bhiwandi Hub, MH", "occurredAt": "2026-09-12T07:22:48.386Z" },
      "createdAt": "2026-09-12T13:22:48.386Z",
      "updatedAt": "2026-09-12T13:22:48.386Z"
    },
    {
      "id": "f668d4a0-9303-4a11-9008-c2ee8c1a632e",
      "shipmentNumber": "SHP/2026-27/0002",
      "orderId": "0c7d3a52-9e41-4b8f-a6c2-5d1e8f3b7a90",
      "orderNumber": "ORD/2026-27/0002",
      "projectId": "620f9396-2b7e-4c51-9d0a-3e8f1c6b4d27",
      "buyerOrg": { "id": "c0ae023c-98c6-4fae-8a9f-568dbdc9590d", "name": "adg" },
      "sellerOrg": { "id": "4e2b9d71-6c3a-4f8e-b1d5-7a0c9e2f6b84", "name": "Arrow Components India" },
      "status": "draft",
      "trackingStatus": "not_dispatched",
      "carrier": null,
      "trackingNumber": null,
      "trackingUrl": null,
      "itemCount": 1,
      "totalQty": 50,
      "value": 2714000,
      "currency": "INR",
      "expectedDeliveryAt": null,
      "dispatchedAt": null,
      "deliveredAt": null,
      "receivedAt": null,
      "lastEvent": null,
      "createdAt": "2026-09-12T13:22:48.386Z",
      "updatedAt": "2026-09-12T13:22:48.386Z"
    }
  ],
  "installments": [
    {
      "id": "8e14d882-1232-4667-9565-90e462c0562b",
      "sequence": 1,
      "label": "Full payment",
      "amount": 18998000,
      "status": "pending",
      "dueDate": null
    }
  ],
  "allowedActions": []
}
```

**Read the numbers on that one line.** 350 ordered; 150 allocated across the two consignments —
**the draft's 50 counts**, which is why `remainingQty` is 200 and not 250; 100 dispatched, because
only one of them has left. `value.dispatched` is 100 × 54280 = 5,428,000 paise, and `shipments.total`
is 2 because neither consignment is cancelled.

Three things the example shows that are easy to get wrong:

- **`lastEvent` is null on the draft** — nothing has happened to it yet — and carries only
  `code` / `description` / `location` / `occurredAt` on the dispatched one.
- **`dueDate` is `null` here, and is a plain `YYYY-MM-DD` when set** — it is a `date` column, never
  an ISO datetime.
- **`allowedActions` is `[]` on the ORDER**, always, for a customer — a customer does not create
  consignments. This is the order-level list only: the *shipment* document (C5) carries its own,
  where a customer legitimately sees `receive` / `report_issue` / `pay_installment`. Two different
  objects, two different vocabularies.

**The derived quantities, by shipment status.** §12.3 defined `allocatedQty` and `remainingQty` but
left the rest implicit; this is what the implementation does, and it is the definition V3's
allocation gate must match.

| Field | Counts shipment_items on shipments where | Replacement rows |
|---|---|---|
| `allocatedQty` | status **not in** (`cancelled`, `returned`) — **drafts included** | **excluded** |
| `dispatchedQty` | status in (`dispatched`, `delivered`, `received`) | included |
| `deliveredQty` | status in (`delivered`, `received`) | included |
| `acceptedQty` / `rejectedQty` | status = `received`, summing the inspection columns | included |

Two consequences worth stating rather than discovering:

- **The later states count toward the earlier ones.** The lifecycle is forward-only, so a delivered
  consignment was dispatched. Counting only `status = 'dispatched'` would make `dispatchedQty`
  *fall* when a box arrives, and break `dispatched ≥ delivered ≥ accepted`.
- **Replacements are excluded from `allocatedQty` only** (D9). They were already allocated by the
  consignment that was rejected — but the replacement units really did leave and really were
  accepted, which is what lets `acceptedQty` reach `orderedQty` and the order close. So
  `dispatchedQty` **can exceed** `orderedQty − cancelledQty`, and `value.dispatched` can exceed the
  order total. The §7.1 `before_dispatch` coverage gate must therefore compute its own
  replacement-excluding figure: a replacement is not a second sale, and charging for it would bill
  the customer twice for one unit.

#### ~~C4~~ — there is no flat shipment list

**Dropped, along with C3 before it.** Both were list endpoints over `ShipmentSummary[]`: C3 was
"this project's consignments", C4 "all of them, filtered". Neither survives, because the customer
reaches a consignment one way — **orders → one order → its shipments → one shipment** — and the
order detail (C2) already nests `shipmentList` for the middle step.

What C4 uniquely offered was the cross-order board: "where is everything, and what is late"
(`trackingStatus=exception,delayed`). That question is real, but nothing asks it in a drill-down
UI, and a second list of the same rows is a second thing to keep in step with the first. It comes
back as its own endpoint if and when a dashboard needs it.

The consequence is that **every consignment route is nested under its order** (C5, C7, C8), so
a shipment is never addressed without the order that owns it. C5–C8 keep their original numbers
rather than shifting up, so existing references still resolve — the same reason §12 kept its
numbering when it moved to this file.

#### C5 `GET /orders/{orderId}/shipments/{shipmentId}` → `ShipmentDetail`

**Nested under the order**, not flat. With C4 dropped, a consignment is only ever reached by
opening the order that owns it — orders → one order → its shipments → one shipment — so there is
no route that finds a shipment without its parent. `orderId` is not decoration: it bounds the
lookup, so a shipment id belonging to a different order reads as 404 rather than being served
under the wrong parent. The same nesting applies to C7 and C8.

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

The vendor's V5 returns the same document with `allowedActions: ["deliver", "return"]` — see the
matrix under V5. `update_tracking` / `add_event` (vendor-only) and `attach_document` (D15) are **never**
advertised, because nothing implements them.

> ⚠️ **`documents` in the example above is aspirational.** It shows what the array will hold once
> `shipment_documents` lands (D15). **In v1 it is always `[]`** — the field exists so a client can be
> built against the final shape rather than gaining an array later. Vendor paperwork reaches the
> buyer as an ordinary project document share meanwhile. The example is kept intact deliberately:
> it is the contract for the next phase, not a description of today's response.

#### ~~C6~~ — the timeline is already on C5

**Dropped.** It was `GET …/events` with a `?since=` cursor, a narrow endpoint whose only purpose
was to poll the timeline more cheaply than refetching the consignment.

It is redundant: **C5 already returns the `events` array**, newest first, capped at the newest 50 — a
ceiling on a read nothing else bounds, far above the three to five rows hand-entered tracking produces.
A screen that has
opened a consignment has the timeline; one that wants it fresher re-reads C5. The saving was a few
hundred bytes per poll, against a second endpoint returning a subset of another one's response —
which is a second thing to keep in step for no behavioural gain.

If polling ever becomes expensive enough to matter, the answer is a cursor on C5 rather than a
parallel endpoint over the same rows. Nothing was built, so nothing is removed.

C7 and C8 keep their numbers.

#### C7 `POST /orders/{orderId}/shipments/{shipmentId}/receive`

> **Not built yet.** The contract below stands; V3 unblocked it, and it is the next thing to build.

```json
{
  "receivedAt": "2026-09-15T11:15:00.000Z",
  "items": [
    { "shipmentItemId": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b51", "receivedQty": 600, "acceptedQty": 590, "rejectedQty": 10, "rejectionReason": "Bent pins on 10 units (tray corner crushed)" },
    { "shipmentItemId": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b52", "receivedQty": 20000, "acceptedQty": 20000, "rejectedQty": 0, "rejectionReason": null }
  ],
  "note": "Reel labels match PO. 10 STM32 quarantined."
}
```

- **Any member of the buyer org may receive** (docs/28 D18). No role gate; their membership is
  recorded on `received_by_membership_id`, so who did it stays answerable without making it a
  permission question.
- Every shipment item must be listed; `acceptedQty + rejectedQty = receivedQty`; `receivedQty` ≤ `quantity`.
- **Accepted quantity always posts to inventory** (D18): a `stock_received` `inventory_item_events`
  row per accepted MPN into the buyer's inventory, with `{ shipmentId, shipmentItemId, orderId }` in
  `details` — the automatic arrival path the inventory schema already reserves. There is no
  `addToInventory` flag: a switch that defaults to "yes" and whose only effect is to stop tracking
  stock is a way to lose inventory by omission. What posts is `accepted_qty`, never `received_qty` —
  units that arrived but failed QC are the vendor's problem (D9), not usable stock.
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

#### C8 `POST /orders/{orderId}/shipments/{shipmentId}/issues`

```json
{ "type": "damaged_in_transit", "description": "Outer box crushed on one corner, tray visible", "documentIds": ["c2d4e6f8-0a1b-4c2d-8e3f-4a5b6c7d8e91"] }
```

`type` ∈ `not_received · damaged_in_transit · wrong_items · short_quantity · other`. Allowed from
`dispatched` onward. `201` → the `ShipmentEvent` (`code: "issue_reported"`, `source: "customer"`).
Photos are the customer's own uploaded documents, shared to the vendor. Resolution (return,
replacement, credit) is outside v1 (docs/28 §10).

### 12.6 Tracking ingestion — neither portal (D8)

| Path | What |
|---|---|
| Vendor-entered | The `deliver` transition today — works for every carrier, from day one. V10 (entering a milestone by hand) is built, and is the only tracking path while no carrier partner exists. |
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
| Delivered | `delivered` | Moves `status → delivered` (source `carrier`), same effects as the `deliver` transition — but `delivered_by_membership_id` stays **null**, because no person acted |
| RTO initiated · RTO delivered | `returned_to_origin` | Vendor confirms with the `return` transition |

Carrier events are **idempotent**: `shipment_events.external_event_id` with a unique
`(shipment_id, source, external_event_id)` means a redelivered webhook or an overlapping poll inserts
nothing twice. `shipments.tracking_status` and `last_tracked_at` are denormalised onto the shipment so
the order detail's `shipmentList` (V2 / C2) renders without scanning events; they are rewritten only when an event is newer
than the last one applied. These three columns are the schema delta over docs/28 §5 (Phase 3b, #11a).

### 12.7 Who can do what, by status

| `status` | Vendor `allowedActions` | Customer `allowedActions` |
|---|---|---|
| `draft` | `edit`, `ready`, `cancel` | — |
| `ready_to_dispatch` | `edit`, `dispatch`, `cancel` | `pay_installment` while the schedule has an unpaid row — required under `before_dispatch` when `coverageShortfall > 0` |
| `dispatched` | `deliver`, `return` | `report_issue` *(C8 not built)* |
| `delivered` | — | `receive` *(C7 not built)*, `report_issue` *(C8 not built)*, `pay_installment` while the schedule has an unpaid row |
| `received` | — | `report_issue` *(C8 not built)*, `pay_installment` while the schedule has an unpaid row |

The vendor column is **derived in code** from the same state table the transition endpoint validates
against (D19), so it and the V5 matrix above cannot drift apart. `attach_document` (D15) and
`update_tracking` (V9) and `add_event` (V10) appear only on the vendor side, while `dispatched`: an action list earns its keep only if
every entry is one the server will accept.
| `returned` · `cancelled` | — | — |

### 12.8 Open points that change these contracts

| # | Question | Affects |
|---|---|---|
| 1 | ~~Release rule default~~ — **Decided (docs/28 D3): `on_delivery`**, frozen on the order at checkout. Where it is *set* (a per-vendor commercial term, or per order) is still open | — |
| 2 | Tracking provider (D8) | V9 / V10 / V16 and §12.6 — all Phase 3b and unbuilt, so nothing shipped today depends on it |
| 3 | ~~Who may receive~~ — **Decided (docs/28 D18): any member of the buyer org** | — |
| 4 | E-way bill threshold: platform config or per vendor | Until settled, `E_WAY_BILL_REQUIRED` is **not enforced** — the bill is recorded when sent, never demanded |
| 5 | ~~Does receive always post to inventory~~ — **Decided (docs/28 D18): always.** `addToInventory` dropped | — |
| 6 | Notifications on dispatch / exception / delivery (email, in-app) | The `dispatch` transition, §12.6, C8 |
| 7 | Tax invoice per shipment (D1, Phase 5) — attached by V14 or generated | V14 `tax_invoice`, C5 `documents` |
| 8 | **`coverageShortfall` does not include the consignment you are reading** (docs/28 D22.1). It counts only what has already dispatched, while the gate counts that *plus this one* — so under `before_dispatch` a `ready_to_dispatch` consignment can show `0` and still be refused `SHIPMENT_NOT_COVERED`. Inert while `on_delivery` is the default | C5 / V5 `orderPayment`, and `dispatch` in `allowedActions` |
| 9 | **The customer action list names `receive` and `report_issue` before C7 and C8 exist** (docs/28 D22.3). The vendor list never names an unbuilt action; the customer list does. Resolves when C7/C8 land | C5 `allowedActions`, §12.7 |
| 10 | **The coverage gate compares pre-tax goods value against tax-inclusive money** (docs/28 D22.4). §7.1.3 defines it this way, but "pay 25%, ship 25%" is not what it delivers at 18% GST. A commercial decision, to settle with D6 | The `dispatch` transition's `SHIPMENT_NOT_COVERED` |

---