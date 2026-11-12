import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { filedReportDownloadSchema } from '../../shared/pdf/report.schema.js';
import { z } from '../../shared/zod.js';
import {
  addShipmentEventSchema,
  attachShipmentDocumentSchema,
  cancelChallanSchema,
  createShipmentSchema,
  deliveryChallanSchema,
  issueChallanSchema,
  shipmentDocumentSchema,
  shipmentLabelsQuerySchema,
  listOrdersQuerySchema,
  orderFulfilmentDetailSchema,
  orderListSchema,
  shipmentDetailSchema,
  transitionShipmentSchema,
  updateShipmentSchema,
  updateShipmentTrackingSchema,
} from './orders.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const orderParam = z.object({
  orgId: z.string().uuid(),
  orderId: z.string().uuid(),
});
const shipmentParam = z.object({
  orgId: z.string().uuid(),
  orderId: z.string().uuid(),
  shipmentId: z.string().uuid(),
});

/**
 * OpenAPI registration for the order reads, on both portals.
 *
 * The list is registered twice — once per tree — because it is one document read from opposite
 * ends: the customer's purchases (C1) and the vendor's sales (V1). Registering it per tree rather
 * than looping over faces (as `documents` does) keeps the two descriptions honest, since what the
 * caller is looking at genuinely differs.
 */
export const registerOrdersDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/orders',
    tags: ['Orders'],
    summary: 'Orders this org must fulfil, with payment and fulfilment status (paged)',
    description:
      'The vendor side of the same list the customer reads — **its sales rather than its ' +
      'purchases**. One order per project per customer, newest first.\n\n' +
      'The work queue: `?fulfilmentStatus=unfulfilled` is everything still owing goods, which ' +
      'is where planning a consignment starts. Drill into one order to see what quantity is ' +
      'left to allocate per line.\n\n' +
      'Filters match the customer list, with the counterparty reversed: **`?buyerOrgId=`** for ' +
      'one customer, plus `status`, `paymentStatus`, `fulfilmentStatus`, `projectId` and ' +
      '`search` over the order number.\n\n' +
      "**Scope is the caller's own membership, never a query parameter.** This tree matches on " +
      "the order's seller; a `buyerOrgId` filter narrows within your own sales and cannot reach " +
      "another vendor's orders. An org holding both faces sees its sales here and its purchases " +
      'on the customer tree — never the same order twice.\n\n' +
      'Money is integer **paise**.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listOrdersQuerySchema },
    responses: {
      200: jsonResponse('A page of orders to fulfil', orderListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/orders',
    tags: ['Orders'],
    summary: "This org's orders, with payment and fulfilment status (filterable, paged)",
    description:
      'Every order this org has placed, newest first — one per vendor per project, since a ' +
      'project sourced from several vendors is several commercial documents.\n\n' +
      '**An order now answers three independent questions, and each filters separately:**\n\n' +
      '| Filter | Axis | Values |\n' +
      '| --- | --- | --- |\n' +
      '| `status` | Is the agreement running? | `draft` · `open` · `closed` · `cancelled` · `expired` |\n' +
      '| `paymentStatus` | How much money arrived? | `unpaid` · `partially_paid` · `paid` |\n' +
      '| `fulfilmentStatus` | How far have the goods got? | `unfulfilled` → `received` |\n\n' +
      'They are genuinely independent: "fully paid but nothing shipped" is ' +
      '`?paymentStatus=paid&fulfilmentStatus=unfulfilled`, a state the single status enum this ' +
      'replaced could not express at all.\n\n' +
      '**There is no separate "orders on this project" endpoint** — that is `?projectId=`. ' +
      'Likewise `?sellerOrgId=` for one vendor, and `?search=` over the order number.\n\n' +
      "**Scope is the caller's own membership, never a query parameter.** This tree matches on " +
      "the order's buyer; a `sellerOrgId` filter narrows within your own purchases and cannot " +
      "reach another buyer's orders.\n\n" +
      '`shipments` on each row are COUNTS, not rows: enough to render "3 shipments, 1 in ' +
      'transit" without making a page of orders an unbounded read. Cancelled consignments are ' +
      'excluded from the total — they released their allocation and are not in flight. The ' +
      'shipments themselves are on the order detail and the shipment list.\n\n' +
      'Money is integer **paise**, as everywhere else on this API.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listOrdersQuerySchema },
    responses: {
      200: jsonResponse('A page of orders', orderListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/orders/{orderId}',
    tags: ['Orders'],
    summary:
      'One order to fulfil: what is left to allocate per line, shipments, schedule',
    description:
      'The screen a consignment is planned from. **The same document the customer reads** — the ' +
      'per-line quantities, the consignments and the payment schedule are identical from both ' +
      'ends — differing only in `allowedActions`.\n\n' +
      '`remainingQty` per line is the number that matters here: `orderedQty − cancelledQty − ' +
      'allocatedQty`, and exactly what a new consignment may draw down. **Drafts already count ' +
      'against it**, so two people planning at the same time cannot both be told the same units ' +
      'are free.\n\n' +
      '**`allowedActions` is gated, not constant.** It contains `create_shipment` only while the ' +
      'order is `open` AND at least one line still has `remainingQty > 0`. An order fully ' +
      'allocated, closed, cancelled or expired returns `[]` — rather than advertising an action ' +
      'that would be refused with `ORDER_NOT_OPEN` or `SHIPMENT_OVER_ALLOCATED`. A held order ' +
      'still allows it: a hold refuses dispatch, not planning.\n\n' +
      '**Two address prefills for creating a consignment**, which requires both `shipTo` and ' +
      '`shipFrom`:\n\n' +
      '- `defaultShipTo` — the delivery address agreed on the PO, frozen at checkout. Prefill ' +
      '`shipTo` with it; the vendor may change it to deliver a consignment elsewhere.\n' +
      '- `defaultShipFrom` — your organization’s default `shipping` address, or its ' +
      '`registered` address when it has none. Read live, not frozen. `null` when neither ' +
      'exists, so the form must let the vendor type one.\n\n' +
      'An order sold by another vendor returns **404**, not 403 — this tree matches on the ' +
      "order's seller, and the endpoint does not confirm that a row it will not return exists.",
    security: [{ bearerAuth: [] }],
    request: { params: orderParam },
    responses: {
      200: jsonResponse(
        'The order with its fulfilment detail',
        orderFulfilmentDetailSchema,
      ),
      400: errorResponse('Invalid order id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Order not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/orders/{orderId}',
    tags: ['Orders'],
    summary:
      'One order: per-line delivered / accepted quantity, shipments, and the schedule',
    description:
      'The whole picture for a single order — what was bought, what has physically moved, and ' +
      'what has been paid. The vendor returns this same document from its own tree; only ' +
      '`allowedActions` differs.\n\n' +
      '**Per-line quantities are derived** by aggregating the consignments, so they answer ' +
      '"where are my goods" without a second call:\n\n' +
      '| Field | Means |\n' +
      '| --- | --- |\n' +
      '| `orderedQty` | What was bought |\n' +
      '| `cancelledQty` | Short-closed — agreed never to ship |\n' +
      '| `allocatedQty` | Committed to a consignment, **including drafts** |\n' +
      '| `dispatchedQty` | Has left the vendor (still counted once delivered or received) |\n' +
      '| `deliveredQty` | Has arrived |\n' +
      "| `acceptedQty` / `rejectedQty` | Outcome of the customer's inspection |\n" +
      '| `remainingQty` | `orderedQty − cancelledQty − allocatedQty` |\n\n' +
      '**Two things that look like bugs and are not.**\n\n' +
      '1. **A draft shipment reduces `remainingQty`** even though nothing has left the building. ' +
      'That is the point: the quantity is spoken for, and two people planning consignments at ' +
      'the same time must not both be told it is free.\n' +
      '2. **`shipmentList` can be longer than `shipments.total`.** The list is the history and ' +
      'keeps cancelled and returned consignments; the counts describe what is in flight, and a ' +
      'cancelled consignment released its quantity back to `remainingQty`.\n\n' +
      "`value` is the same quantities in money, at each line's frozen unit price. `installments` " +
      "is the customer's own payment schedule, exactly as chosen at checkout — a shipment never " +
      'creates or reorders one, so money and goods are read side by side rather than joined.\n\n' +
      '`allowedActions` is **always empty here**: a customer does not create shipments.\n\n' +
      '**`defaultShipTo` is the delivery address agreed on the PO**, frozen at checkout. It is the ' +
      'default a consignment ships to, not a record of where one went — each shipment carries its ' +
      'own `shipTo`, which may differ when deliveries are split across sites. `defaultShipFrom` ' +
      'is the vendor’s default dispatch address (its default `shipping` address, else its ' +
      '`registered` one, or `null`), read live — the vendor uses it as a prefill.\n\n' +
      'A cross-org order id returns **404**, not 403 — the endpoint does not confirm that an ' +
      'order it will not return exists.',
    security: [{ bearerAuth: [] }],
    request: { params: orderParam },
    responses: {
      200: jsonResponse(
        'The order with its fulfilment detail',
        orderFulfilmentDetailSchema,
      ),
      400: errorResponse('Invalid order id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Order not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}',
    tags: ['Orders'],
    summary: 'One consignment you are shipping: contents, timeline, and what to do next',
    description:
      '**The same document the customer reads** — contents, timeline, addresses, e-way bill and ' +
      "the order's money position are identical from both ends. Only `allowedActions` differs.\n\n" +
      'Here it is the VENDOR vocabulary, by status:\n\n' +
      '| Status | You may |\n' +
      '| --- | --- |\n' +
      '| `draft` | `edit`, `ready`, `cancel` |\n' +
      '| `ready_to_dispatch` | `edit`, `dispatch`, `cancel` |\n' +
      '| `dispatched` | `deliver`, `return`, `update_tracking`, `add_event` |\n' +
      '| `delivered` · `received` · `returned` · `cancelled` | — |\n\n' +
      '`edit` is the PATCH on this path and the five lifecycle names are `action` values the ' +
      'transition endpoint accepts at that status, so the client posts the name back without ' +
      're-deriving the state machine. `update_tracking` and `add_event` have their own paths ' +
      '(`PATCH …/tracking`, `POST …/events`), as does the paperwork (`…/documents`, ' +
      '`…/challan`).\n\n' +
      "`delivered` is the vendor's last stop — what follows is the customer's inspection.\n\n" +
      'A consignment on an order sold by another vendor returns **404**.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam },
    responses: {
      200: jsonResponse('The consignment in full', shipmentDetailSchema),
      400: errorResponse('Invalid order or shipment id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Shipment not found on this order'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}',
    tags: ['Orders'],
    summary: 'One consignment: contents, timeline, and where the order stands',
    description:
      'A single shipment in full — what is in the box, everywhere it has been, and what you may ' +
      'do with it next.\n\n' +
      '**Nested under the order on purpose.** A consignment is always reached by opening the ' +
      'order that owns it, so there is no flat `/shipments` list; `orderId` scopes the lookup, ' +
      'and a shipment id belonging to a different order reads as **404**.\n\n' +
      '**Two statuses, and they move independently.** `status` is the lifecycle — who may act ' +
      'next. `trackingStatus` is where the box physically is: a `dispatched` consignment travels ' +
      'through `picked_up → in_transit → out_for_delivery` without its lifecycle changing at ' +
      'all.\n\n' +
      '`items` carry what ACTUALLY shipped — `shippedMpnOrName`, `manufacturer`, `dateCode`, ' +
      '`lotNumber` and `manufacturerLotCode` — which can differ from what was ordered when an ' +
      'approved alternate is sent. ' +
      'The inspection quantities (`receivedQty` / `acceptedQty` / `rejectedQty`) are **null until ' +
      'you receive it**, and null is meaningful: it is "not yet inspected", not "nothing ' +
      'accepted".\n\n' +
      "`events` are newest first, by the carrier's own clock (`occurredAt`) rather than when we " +
      'learned of them (`createdAt`) — scans arrive late and out of order. `actor` is null for ' +
      'carrier and system events, because nobody clicked anything. The **newest 50** are ' +
      'returned, and there is no separate events endpoint — nothing today produces more.\n\n' +
      "`orderPayment` is the **order's** money position, not this consignment's, so the screen " +
      "can explain a held dispatch without another call. `coverageShortfall` is the gate's " +
      'shortfall: it is `0` under `on_delivery` however far the money is behind, because nothing ' +
      'is being withheld.\n\n' +
      '`documents` is **always empty** in this version — per-consignment paperwork is deferred; ' +
      'vendor files reach you as ordinary project documents meanwhile.\n\n' +
      '`allowedActions` is what YOU may do at this status: `receive` once delivered, ' +
      '`report_issue` from dispatch onward, and `pay_installment` whenever the schedule still ' +
      'has an unpaid row.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam },
    responses: {
      200: jsonResponse('The consignment in full', shipmentDetailSchema),
      400: errorResponse('Invalid order or shipment id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Shipment not found on this order'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments',
    tags: ['Orders'],
    summary: 'Draft the next consignment against an order and allocate its quantity',
    description:
      'Creates a consignment in `draft` and reserves the quantity it carries. **Nothing ships ' +
      'yet** — the draft is a working document, edited until it is packed, and moved through the ' +
      'lifecycle by the transition endpoint.\n\n' +
      '**The allocation ceiling is the thing to understand.** Each line may draw down at most ' +
      '`remainingQty` — `orderedQty − cancelledQty − allocatedQty` from the order detail — and ' +
      '**other drafts already count against it**. That is deliberate: two people planning ' +
      'consignments at the same moment must not both be told the same units are free. The check ' +
      'is made under a row lock, so the answer is authoritative rather than advisory, and a ' +
      'request that exceeds it is refused with `SHIPMENT_OVER_ALLOCATED` **listing every ' +
      'offending line** in `details.lines` as `{ orderItemId, requested, remaining }` — all of ' +
      'them, so a twenty-line consignment is corrected in one pass.\n\n' +
      '`items` carries what ACTUALLY ships — `shippedMpnOrName`, `manufacturer`, `dateCode`, ' +
      '`lotNumber` and `manufacturerLotCode` — which may differ from what was ordered when an ' +
      'approved alternate is sent. All optional: only component sourcing has an MPN at all. ' +
      '`dateCode` is free text (YYWW is the common case, not the only one), bounded at 16 ' +
      'characters.\n\n' +
      '**Two lots, and they are different facts.** `lotNumber` is the VENDOR’s own reference for ' +
      'what they picked; `manufacturerLotCode` is what is printed on the reel by whoever made ' +
      'the part, and it is the one a recall names. Both are read off the same label at the same ' +
      'moment, which is why they are captured here beside the date code rather than at the ' +
      'buyer’s gate. All three are stamped onto the receipt line when the consignment is ' +
      'dispatched, so the gate sees what the vendor declared; what the gate itself reads off the ' +
      'reel is recorded on the GRN, and the two stay comparable.\n\n' +
      '**Addresses.** `shipTo` is **required** and is never defaulted server-side: prefill it ' +
      'from the order detail’s `defaultShipTo` and send back what the vendor confirmed, or a ' +
      'different address to deliver this consignment elsewhere, which large buyers routinely do. ' +
      '`shipFrom` is **also required** — the warehouse the consignment leaves from; prefill it ' +
      'from the order detail’s `defaultShipFrom` when that is not null. On edit, either address ' +
      'can be replaced but not cleared.\n\n' +
      'The order must be `open`; `draft`, `closed`, `cancelled` and `expired` are refused with ' +
      '`ORDER_NOT_OPEN`. A held order is still fine — a hold refuses dispatch, not planning.\n\n' +
      'Returns the full consignment, identical to reading it back, with ' +
      '`allowedActions: ["edit", "ready", "cancel"]`. **No installment is created** and no money ' +
      'moves: the payment schedule is the customer’s own and a consignment never touches it.',
    security: [{ bearerAuth: [] }],
    request: { params: orderParam, body: jsonBody(createShipmentSchema) },
    responses: {
      201: jsonResponse('The consignment, as drafted', shipmentDetailSchema),
      400: errorResponse(
        'Body invalid (including a missing `shipTo` or `shipFrom`), or a line sent twice',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this organization, or not the vendor on this order',
      ),
      404: errorResponse('Order not found, or a line in items is not on it'),
      409: errorResponse(
        'Order is not open, or the allocation exceeds what is left to ship',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}',
    tags: ['Orders'],
    summary: 'Edit a consignment that has not left yet',
    description:
      'A draft is a working document — fix a date code, add the packing list, move a quantity ' +
      'between consignments. Editing exists so none of that requires cancelling and recreating, ' +
      'which would burn a shipment number and leave the customer looking at a cancelled ' +
      'consignment.\n\n' +
      'Allowed while the consignment is `draft` or `ready_to_dispatch`. Once it is `dispatched` ' +
      'the goods have left and the record is history: `SHIPMENT_NOT_EDITABLE`.\n\n' +
      '**Absent and null mean different things.** A field you leave out is untouched; a field you ' +
      'send as `null` is cleared. `shipTo` and `shipFrom` are the exception — they can be ' +
      'replaced but never cleared, because both are required when the consignment is created. ' +
      'An empty body is a `400`: it would record an edit in which nothing changed.\n\n' +
      '**`items` is a whole replacement, not a patch.** Send the full set of lines you want the ' +
      'consignment to carry; anything you omit is removed from it. The allocation is then ' +
      're-derived under the same lock V3 uses — but with **this** consignment’s own lines ' +
      'excluded, so re-sending a quantity unchanged is a no-op rather than a request to allocate ' +
      'it twice. You are measured against what every OTHER live consignment has taken.\n\n' +
      'Returns the full consignment, identical to reading it back, and records an `updated` event ' +
      'on its timeline.',
    security: [{ bearerAuth: [] }],
    request: {
      params: shipmentParam,
      body: jsonBody(updateShipmentSchema),
    },
    responses: {
      200: jsonResponse('The consignment, as edited', shipmentDetailSchema),
      400: errorResponse('Body invalid, empty, or a line sent twice'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this organization, or not the vendor on this order',
      ),
      404: errorResponse(
        'Shipment not found on this order, or a line is not on the order',
      ),
      409: errorResponse(
        'Already dispatched, or the allocation exceeds what is left to ship',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/transition',
    tags: ['Orders'],
    summary: 'Move a consignment along its lifecycle',
    description:
      '**One endpoint for all five lifecycle moves**, chosen with `action`: `ready` · `dispatch` ' +
      '· `deliver` · `return` · `cancel`. Post back the name the server handed you in ' +
      '`allowedActions` — that list is derived from the same state table this endpoint validates ' +
      'against, so anything advertised will be accepted, and anything absent would be refused.\n\n' +
      '| `action` | From | To | Body |\n' +
      '| --- | --- | --- | --- |\n' +
      '| `ready` | `draft` | `ready_to_dispatch` | optional `boxCount` / `totalWeightKg` / `shipmentType` / `transportMode` — the last chance to correct what was actually packed |\n' +
      '| `dispatch` | `ready_to_dispatch` | `dispatched` | `carrier`, `trackingNumber`, optional `trackingUrl` / `eWayBill` / `challanNumber` / `challanDate` / `expectedDeliveryAt` |\n' +
      '| `deliver` | `dispatched` | `delivered` | optional `deliveredAt`, `receivedByName` |\n' +
      '| `return` | `dispatched` | `returned` | `reason` |\n' +
      '| `cancel` | `draft` · `ready_to_dispatch` | `cancelled` | `reason` |\n\n' +
      '**Two gates, both only on `dispatch`.** A held order refuses dispatch — `ORDER_ON_HOLD` — ' +
      'but not planning, because a hold pauses a programme without unwinding allocations. And ' +
      'under `before_dispatch`, goods may only leave within what has been paid: ' +
      '`SHIPMENT_NOT_COVERED` carries `amountPaid`, `dispatchedValue`, `shortfall` and ' +
      '`nextInstallmentId`, so the screen can say what to pay next. Under `on_delivery` nothing ' +
      'gates dispatch at all.\n\n' +
      '**Dispatch takes stocked parts off your shelf.** Each component line whose MPN matches one ' +
      'of your inventory items leaves your stock in the same transaction, oldest expiry first and ' +
      "never from an expired lot, using this project's own reservation before free stock (the " +
      'reservation drops by what shipped and becomes `consumed` once used up). Stock reserved for ' +
      'another project is never taken: not enough is `SHIPMENT_STOCK_SHORT`, with `mpn`, ' +
      '`available` and `shipping` in `details`, and the dispatch does not happen. Lines you do not ' +
      'stock (boards, assemblies, parts you never listed) move no stock. A `return` puts every ' +
      'piece back in the bin and lot it left from.\n\n' +
      '**`return` and `cancel` release their quantity** back to `remainingQty`, so it can ship on ' +
      'another consignment. Neither touches the installment schedule — money and goods are ' +
      'separate schedules that meet only through value.\n\n' +
      '**`status` and `trackingStatus` are different things.** Dispatching sets the lifecycle to ' +
      '`dispatched` and tracking to `picked_up`; tracking then moves on its own through ' +
      '`in_transit` and `out_for_delivery` while the lifecycle sits still.\n\n' +
      "The order's `fulfilmentStatus` is recomputed from its consignments in the same " +
      'transaction — it is always derived, never set directly.\n\n' +
      '**The timestamps must make sense.** `dispatchedAt`, `deliveredAt` and `returnedAt` are ' +
      'optional — omit them or send `null` and the server uses its own clock. Send them as your ' +
      'own local time WITH its offset (`2026-09-16T15:56:00+05:30`) or as UTC (`…Z`); both are ' +
      'accepted and stored as the same instant, and responses are always UTC. A string with no ' +
      'zone at all is refused, because the server cannot tell whose afternoon it was. Sent, they mean ' +
      '"this already happened", so a value more than 5 minutes ahead of the server (the allowance ' +
      'for a device clock or a minutes-only picker being out) is `TRANSITION_TIME_IN_FUTURE`. A ' +
      '`deliveredAt` / `returnedAt` that falls **within those 5 minutes before** the recorded ' +
      'dispatch is taken as "just now" and stored as the dispatch time; earlier than that it is ' +
      '`TRANSITION_BEFORE_DISPATCH`, which carries both times in `details`.\n\n' +
      '**And nothing may predate the consignment itself.** A timestamp earlier than when the ' +
      'consignment was packed — or, if it never was, when it was created — is ' +
      '`TRANSITION_BEFORE_SHIPMENT`, with the floor and the value you sent in `details`. This ' +
      'catches the stamp that passes every other check: a dispatch recorded at 11:59 on a ' +
      'consignment drafted at 17:28 is in the past, and follows no earlier dispatch, but says ' +
      'the goods left five hours before anyone packed them. It is refused rather than adjusted, ' +
      'because `dispatchedAt` is the floor every later milestone is measured against.\n\n' +
      '**An e-way bill is recorded when you send it and never demanded:** the threshold that ' +
      'would make it mandatory is not yet configured anywhere, and refusing a dispatch against a ' +
      'number nobody has agreed would block real shipments. But when you do send `eWayBill`, both ' +
      '`number` and `validUntil` are required — every generated bill carries a validity, and the ' +
      'pair is stored as a unit.\n\n' +
      '**The delivery challan is optional too.** `challanNumber` and `challanDate` are the ' +
      "vendor's DC, and each may be sent without the other. They are copied onto the buyer's " +
      'expected receipt, so the gate checks the paper against them instead of typing them in.',
    security: [{ bearerAuth: [] }],
    request: {
      params: shipmentParam,
      body: jsonBody(transitionShipmentSchema),
    },
    responses: {
      200: jsonResponse('The consignment, after the transition', shipmentDetailSchema),
      400: errorResponse(
        'Body invalid for this action, no packing list to become ready, or a timestamp in the ' +
          'future or before the dispatch',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this organization, or not the vendor on this order',
      ),
      404: errorResponse('Shipment not found on this order'),
      409: errorResponse(
        'Not a legal transition from the current status, the order is on hold, the ' +
          'dispatched value is not covered by what has been paid, or not enough stock to ship ' +
          '(SHIPMENT_STOCK_SHORT)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/events',
    tags: ['Orders'],
    summary: 'Record a tracking milestone on a dispatched consignment',
    description:
      'How the customer learns where the goods are between dispatch and delivery while **no ' +
      'carrier integration exists** — the vendor enters each milestone by hand. It appears on the ' +
      'shipment timeline for both sides.\n\n' +
      '| `code` | Moves `trackingStatus` to |\n' +
      '| --- | --- |\n' +
      '| `in_transit` | `in_transit` |\n' +
      '| `out_for_delivery` | `out_for_delivery` |\n' +
      '| `delivery_attempted` | `delivery_attempted` |\n' +
      '| `delayed` | `delayed` |\n' +
      '| `exception` | `exception` — damaged, lost, held; needs a person on either side |\n' +
      '| `note` | nothing — timeline only; `description` is required |\n\n' +
      '**Not here:** `picked_up` is set by the `dispatch` transition, and delivery and returns ' +
      'go through the `deliver` / `return` transitions, because those also move the lifecycle.\n\n' +
      '**Only while `dispatched`** — anything else is `SHIPMENT_NOT_IN_TRANSIT`. The vendor ' +
      'actions list carries `add_event` exactly then.\n\n' +
      '**`occurredAt` is when it happened**, defaulting to now, because milestones are often ' +
      'entered later. Local time with an offset (`+05:30`) or UTC are both accepted; a string ' +
      'with no zone is refused. More than 5 minutes ahead of the server is `EVENT_IN_FUTURE`; within 5 ' +
      'minutes BEFORE the dispatch it is taken as "just now" and stored as the dispatch time (so ' +
      'a minutes-only picker and a slow device clock are not rejected), and earlier than that is ' +
      '`EVENT_BEFORE_DISPATCH`. **`trackingStatus` follows ' +
      'the newest `occurredAt`, not the newest entry:** recording an older milestone after a ' +
      'newer one adds it to the timeline without moving the status back.\n\n' +
      '`description` defaults to a readable label for the code; `location` is free text. The ' +
      "shipment's lifecycle `status` and the order's `fulfilmentStatus` do not change.\n\n" +
      'Returns the full consignment, identical to reading it back.',
    security: [{ bearerAuth: [] }],
    request: {
      params: shipmentParam,
      body: jsonBody(addShipmentEventSchema),
    },
    responses: {
      201: jsonResponse(
        'The consignment, with the event on its timeline',
        shipmentDetailSchema,
      ),
      400: errorResponse(
        'Body invalid, a note without a description, or `occurredAt` before the dispatch or in ' +
          'the future',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this organization, or not the vendor on this order',
      ),
      404: errorResponse('Shipment not found on this order'),
      409: errorResponse('The consignment is not dispatched'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/tracking',
    tags: ['Orders'],
    summary: 'Correct the carrier, AWB, e-way bill or ETA of a dispatched consignment',
    description:
      'The details entered at `dispatch` are locked by every other endpoint once the goods have ' +
      'left. This is how they are corrected: a mistyped AWB, an e-way bill generated after the ' +
      'truck left, a hand-over to another courier, a new ETA.\n\n' +
      '**Only while `dispatched`** — anything else is `SHIPMENT_NOT_IN_TRANSIT`. The vendor ' +
      'actions list carries `update_tracking` exactly then. Before dispatch, edit the draft ' +
      'instead (`PATCH …/shipments/{shipmentId}`).\n\n' +
      '**Absent and null mean different things.** A field you leave out is untouched; ' +
      '`trackingUrl`, `eWayBill` and `expectedDeliveryAt` sent as `null` are cleared. An ' +
      '`eWayBill` is the pair `{ number, validUntil }` — both required together, so correcting a ' +
      'number cannot silently drop the validity, and `null` removes the bill entirely. ' +
      '`trackingUrl` must be an **`http` or `https`** link (both portals render it as a clickable ' +
      '"track" link, so other schemes are refused); send `null` to remove it. `carrier` ' +
      'and `trackingNumber` can be replaced but never cleared, because dispatch requires them. ' +
      'An empty body is a `400`.\n\n' +
      '**Every real change is on the timeline.** One `tracking_updated` event lists each changed ' +
      'field as old → new (for example `AWB 12345 → 12354; ETA 2026-09-15 12:30 UTC → ' +
      '2026-09-17 12:30 UTC`), with who made it, and both sides see it. Values sent that match ' +
      'what is stored are ignored; if nothing differs, nothing is written.\n\n' +
      '**Addresses and items are not here.** They are printed on the AWB, the e-way bill and the ' +
      'invoice, so a change after dispatch is a `return` and a new consignment, not an edit.\n\n' +
      '`status`, `trackingStatus` and the order’s `fulfilmentStatus` do not change — a corrected ' +
      'AWB does not mean the parcel moved. Returns the full consignment.',
    security: [{ bearerAuth: [] }],
    request: {
      params: shipmentParam,
      body: jsonBody(updateShipmentTrackingSchema),
    },
    responses: {
      200: jsonResponse(
        'The consignment, with its corrected details',
        shipmentDetailSchema,
      ),
      400: errorResponse('Body invalid or empty'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this organization, or not the vendor on this order',
      ),
      404: errorResponse('Shipment not found on this order'),
      409: errorResponse('The consignment is not dispatched'),
      default: errorResponse('Unexpected error'),
    },
  });

  // ---- The consignment's paperwork (docs/40) ------------------------------------------------

  const documentsResponse = z
    .object({ documents: z.array(shipmentDocumentSchema) })
    .openapi('ShipmentDocumentList');
  const challanResponse = z
    .object({ challan: deliveryChallanSchema })
    .openapi('DeliveryChallanResponse');

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/documents',
    tags: ['Orders'],
    summary: 'Attach a paper issued elsewhere',
    description:
      'Files an **e-way bill**, a **tax invoice**, or a delivery challan cut outside this ' +
      'system, against one consignment.\n\n' +
      'Neither an e-way bill nor a tax invoice can be GENERATED here, and that is deliberate: ' +
      'the first is numbered by the government portal and the second by your accounting ' +
      'system, so issuing either here would put a second source of truth under a legal ' +
      'number. Upload the file first (`POST /uploads/document`) and send the `documentId` it ' +
      'returns.\n\n' +
      'One paper of each kind per consignment — re-filing a corrected scan replaces the ' +
      'previous one. `docNumber` is what is printed on the paper, and may be sent later.\n\n' +
      'A consignment that already has a challan **we issued** refuses a `delivery_challan` ' +
      'upload with **409**: both would claim to be its challan while carrying different ' +
      'numbers. Cancel ours first.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam, body: jsonBody(attachShipmentDocumentSchema) },
    responses: {
      201: jsonResponse('The consignment paperwork after the attach', documentsResponse),
      400: errorResponse('Invalid shipment id or body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the vendor on this order'),
      404: errorResponse('Consignment or file not found'),
      409: errorResponse('A challan is already issued for this consignment'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/documents/{documentRowId}',
    tags: ['Orders'],
    summary: 'Detach an uploaded paper',
    description:
      'Removes a file filed against this consignment. The file itself stays in the ' +
      "organization's documents; only the link to the consignment goes.\n\n" +
      'A **generated challan cannot be removed** — its number is in a series an auditor reads ' +
      'end to end, and deleting the row would leave a hole nobody can account for. Cancel it ' +
      'instead (**409**).',
    security: [{ bearerAuth: [] }],
    request: {
      params: shipmentParam.extend({ documentRowId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('The consignment paperwork after the removal', documentsResponse),
      400: errorResponse('Invalid id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the vendor on this order'),
      404: errorResponse('Document not found on this consignment'),
      409: errorResponse('A generated challan is cancelled, not removed'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/challan',
    tags: ['Orders'],
    summary: 'Issue the delivery challan',
    description:
      'Allocates this consignment its delivery challan number and records the document.\n\n' +
      "The number is the **server's**, from your organization's own counter: " +
      '`EL-DC-26-0001` — your letters, the document, the financial year, the counter. It ' +
      'restarts on 1 April, and a number is never reused.\n\n' +
      '**Idempotent.** A consignment that already has a live challan returns that one rather ' +
      'than burning a second number, so a retried request cannot put a gap in a series an ' +
      'auditor reads.\n\n' +
      '**Only before dispatch** (`draft` or `ready_to_dispatch`). The challan is the paper the ' +
      'goods move on, so issuing one for a consignment that has already left describes a ' +
      'journey that happened without it (**409**).\n\n' +
      'Issuing **freezes the consignment**: its lines and addresses may no longer be edited, ' +
      'because the challan prints them by reading them back. Cancelling releases it.\n\n' +
      '`purpose` is printed as "Challan Type" and cannot be derived — five samples for testing ' +
      'and five thousand against a purchase order are identical in the data.\n\n' +
      'The PDF is **rendered by the server** in the same request, stored, and filed in your ' +
      "organization's documents (Commercial). It is not shared with the customer. If the " +
      'render fails the challan is still issued, with `documentGeneratedAt` null, and ' +
      '`…/challan/render` completes it: the number stands either way, since it is never reused.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam, body: jsonBody(issueChallanSchema) },
    responses: {
      201: jsonResponse('The issued challan', challanResponse),
      400: errorResponse('Invalid shipment id or body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the vendor on this order'),
      404: errorResponse('Consignment not found'),
      409: errorResponse('The consignment has already been dispatched'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/challan/render',
    tags: ['Orders'],
    summary: 'Render a challan left without its PDF',
    description:
      "Draws the live challan's PDF on the server, for a challan that was numbered but never " +
      'rendered: what a failed render at issue leaves behind.\n\n' +
      '**Idempotent.** A challan that already has its file is returned as it is; an issued ' +
      'challan is never drawn twice, because the PDF is the record.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam },
    responses: {
      200: jsonResponse('The challan, with its file', challanResponse),
      400: errorResponse('Invalid order or shipment id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the vendor on this order'),
      404: errorResponse('Consignment not found on this order, or no live challan on it'),
      503: errorResponse('PDF rendering is not configured (PDF_RENDERER_UNAVAILABLE)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/challan/cancel',
    tags: ['Orders'],
    summary: 'Void a numbered challan',
    description:
      'Voids the challan and releases the consignment to be edited again.\n\n' +
      'The row stays and **the number is never reused**, so the series can be read end to end ' +
      'and every number accounted for. This is the only honest way to correct a numbered ' +
      'document: void it, fix the consignment, issue another.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam, body: jsonBody(cancelChallanSchema) },
    responses: {
      200: jsonResponse('The cancelled challan', challanResponse),
      400: errorResponse('Invalid shipment id or body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the vendor on this order'),
      404: errorResponse('No live challan on this consignment'),
      409: errorResponse('That challan has already been cancelled'),
      default: errorResponse('Unexpected error'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/orders/{orderId}/shipments/{shipmentId}/labels',
    tags: ['Orders'],
    summary: 'Shipping labels as a PDF',
    description:
      "Renders the consignment's shipping labels on the server and returns a short-lived " +
      'download link. **One sticker-sized page per box** — `Box 1 of N` … `Box N of N`, from ' +
      '`boxCount` — in ONE PDF, because a warehouse prints the set in one go.\n\n' +
      'Each label carries a Code 128 of the shipment number, and a second one of the AWB **only ' +
      'when a booking exists**: a placeholder is the one thing that must never be printed, since ' +
      'a scanner cannot tell one from a real value.\n\n' +
      '`widthIn` × `heightIn` are inches, defaulting to the 4×6in shipping standard, which is ' +
      'also the **minimum** — smaller stock is refused with **400** `LABEL_STOCK_TOO_SMALL` ' +
      'rather than rendered, because a Code 128 below a minimum module width silently stops ' +
      'scanning. Larger stock gets the same arrangement with more room; whichever side is longer ' +
      'picks portrait or landscape. **The arrangement may change with the size; the facts never ' +
      'do.**\n\n' +
      'The PDF is stored and only rendered again when what the labels say changes — and once the ' +
      'consignment is dispatched the stored bytes are served unchanged, because by then the ' +
      'sticker is physically on the carton. Labels are generated automatically on `ready` and ' +
      'again on `dispatch`, so this endpoint is normally a reprint.\n\n' +
      'An `international` consignment prints its commercial invoice reference and its ' +
      'destination country where a domestic one prints the e-way bill. 409 `SHIPMENT_CANCELLED` ' +
      'for a cancelled consignment; 503 `PDF_RENDERER_UNAVAILABLE` where PDF rendering is not ' +
      'configured.',
    security: [{ bearerAuth: [] }],
    request: { params: shipmentParam, query: shipmentLabelsQuerySchema },
    responses: {
      200: jsonResponse('A link to the labels PDF', filedReportDownloadSchema),
      400: errorResponse('Invalid id or query, or stock below 4x6in'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the vendor on this order'),
      404: errorResponse('Consignment not found on this order'),
      409: errorResponse('SHIPMENT_CANCELLED'),
      default: errorResponse('Unexpected error'),
    },
  });
};
