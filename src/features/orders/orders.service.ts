import createError from 'http-errors';
import {
  remainingQtyOf,
  toOrderFulfilmentDetail,
  toOrderSummary,
  toShipmentDetail,
} from './orders.dto.js';
import type {
  OrderDetailHeaderRow,
  OrderLineFulfilmentRow,
  OrderScope,
  OrdersRepository,
} from './orders.repository.js';
import {
  CLOCK_GRACE_MS,
  isShipmentInTransit,
  canTransition,
  isShipmentEditable,
  SHIPMENT_TRANSITION_ACTIONS,
  SHIPMENT_TRANSITION_TARGET,
  type AddShipmentEventInput,
  type CreateShipmentInput,
  type ShipmentManualEventCode,
  type ListOrdersQuery,
  type OrderFulfilmentDetail,
  type OrderList,
  type ShipmentDetail,
  type TransitionShipmentInput,
  type UpdateShipmentInput,
  type UpdateShipmentTrackingInput,
} from './orders.schema.js';
import type { QuotePackagingSnapshot } from '../../db/schema/index.js';
import type { PackagingRepository } from '../packaging/packaging.repository.js';
import type { ShipmentDocumentService } from './orders.documents.service.js';
import type { OrdersShipmentRepository } from './orders.shipment.repository.js';
import { toStoredAddress, toWeightParam } from './orders.util.js';

/**
 * Who is acting, for the writes. The reads need only the scope — which side of the order the
 * caller is on — but a write also has to record WHO made it: `shipments.created_by_membership_id`
 * and the `shipment_events` actor. Carried as one value so a handler cannot pass a scope from one
 * membership and an actor from another.
 */
export type OrderActor = { scope: OrderScope; membershipId: string };

/** What a milestone reads as on the timeline when the vendor gives no description. */
const MANUAL_EVENT_DEFAULT_DESCRIPTION: Record<
  Exclude<ShipmentManualEventCode, 'note'>,
  string
> = {
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivery_attempted: 'Delivery attempted',
  delayed: 'Delayed',
  exception: 'Exception — needs attention',
};

/**
 * Business logic for the order plane, on BOTH portals (docs/29 C1, C2, C5 and V1, V2, V3, V5).
 *
 * Thin on the reads by design: "only your own" is expressed as the org scope handed to the
 * repository rather than as a check here, and one set of mappers serves both sides, because a
 * customer's purchase and a vendor's sale are the same document read from opposite ends — only
 * `allowedActions` differs between them.
 *
 * The WRITES are where rules actually live, and they are split on one principle: checks that can
 * be answered in context belong here, and checks that can RACE belong to the repository, under
 * its lock. `createShipment` is the worked example.
 */

export const createOrdersService = (deps: {
  repo: OrdersRepository;
  shipmentRepo: OrdersShipmentRepository;
  // The packaging catalogue, for freezing the form a consignment is packed in. Required, not
  // optional like the documents service below: a dispatch that silently dropped the packaging
  // because nobody wired the repo would look exactly like a dispatcher leaving it blank.
  packagingRepo: PackagingRepository;
  // The consignment's paperwork (docs/40). Optional so the many callers that only read orders
  // need not wire it; without it a consignment simply reports no documents.
  documentsService?: ShipmentDocumentService;
}) => {
  const { repo, shipmentRepo, packagingRepo, documentsService } = deps;

  /**
   * Turn each line's `packagingId` into the snapshot the row stores.
   *
   * One query however many lines are on the consignment — a component-sourcing dispatch of two
   * hundred MPNs must not become two hundred catalogue reads. An id that does not come back is
   * unknown or retired (the repository filters to active), and either way the write is refused
   * naming the offending id rather than storing a form the catalogue would not recognise. Same
   * contract as the quote write paths (`fab.quote.service.ts`).
   */
  const resolvePackagings = async (
    items: readonly { packagingId?: string | null }[],
  ): Promise<Map<string, QuotePackagingSnapshot>> => {
    const ids = [
      ...new Set(items.flatMap((item) => (item.packagingId ? [item.packagingId] : []))),
    ];
    const found = await packagingRepo.findActiveByIds(ids);
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw createError(400, `Packaging ${missing[0]} is unknown or no longer active`, {
        code: 'SHIPMENT_PACKAGING_INVALID',
        details: { packagingIds: missing },
      });
    }
    return found;
  };

  /**
   * A page of the caller's orders, newest first.
   *
   * `buyerOrgId` is resolved from the caller's membership, never from the query — a customer
   * asks about its own orders, and an org id in the filter would be a way to ask about someone
   * else's. `sellerOrgId` IS a filter, because "orders from this vendor" is a question the buyer
   * is entitled to ask about its own orders.
   */
  const listOrders = async (
    scope: OrderScope,
    query: ListOrdersQuery,
  ): Promise<OrderList> => {
    const { limit, offset } = query;
    // `scope` goes in AFTER the spread, deliberately. The query carries `sellerOrgId` and
    // `buyerOrgId` as counterparty filters, and one of those names the same column the scope
    // pins; spreading last would let a query parameter overwrite the caller's own side.
    const { rows, total } = await repo.list({ ...query, scope });
    return {
      orders: rows.map(toOrderSummary),
      pagination: { total, limit, offset },
    };
  };

  /**
   * One order with its per-line fulfilment, its shipments and its payment schedule (docs/29 C2).
   *
   * Only the HEADER read is org-scoped, and that is deliberate: it is what proves the order belongs
   * to the caller, so the three child reads key on `orderId` alone. A reviewer should flag an
   * unscoped `where order_id = $1` — the answer is that it is unreachable until the line above has
   * already returned a row for this buyer. Same shape `payment.order.repository.findDetail` uses.
   *
   * A cross-org id is a 404, not a 403 — the endpoint must not confirm that a row it won't return
   * exists.
   */
  const getOrder = async (
    scope: OrderScope,
    orderId: string,
  ): Promise<OrderFulfilmentDetail> => {
    const header = await repo.findDetail(scope, orderId);
    if (!header) throw createError(404, 'Order not found');

    // Independent of each other, so fetched together. Not a snapshot — a shipment created between
    // them would show in one and not the other. Accepted: this is a read-only, non-financial view,
    // and the same is true of the payments detail read it mirrors.
    // `defaultShipFrom` is read for both sides. It is the vendor's prefill for creating a
    // consignment, and the customer sees the same address anyway on every shipment's `shipFrom`,
    // so one document for both portals costs nothing worth hiding.
    const [lines, shipments, installments, defaultShipFrom] = await Promise.all([
      repo.listLineFulfilment(orderId),
      repo.listShipments(orderId),
      repo.listInstallments(orderId),
      repo.findDefaultShipFrom(header.sellerOrgId),
    ]);

    return toOrderFulfilmentDetail({
      header,
      lines,
      shipments,
      installments,
      defaultShipFrom,
      allowedActions: orderActions(scope, header, lines),
    });
  };

  /**
   * One consignment of one order (docs/29 C5).
   *
   * Nested under the order deliberately: the customer reaches a shipment by opening the order it
   * belongs to, and passing `orderId` scopes the lookup instead of trusting a bare shipment id.
   *
   * `orderPayment` is ORDER-level, so `dispatchedValue` is re-derived from the order's lines using
   * the same aggregation C2 exposes — one definition of "dispatched value", not a second one that
   * would quietly disagree with the order screen the customer just came from.
   */
  const getShipment = async (
    scope: OrderScope,
    orderId: string,
    shipmentId: string,
  ): Promise<ShipmentDetail> => {
    const header = await repo.findShipmentDetail(scope, orderId, shipmentId);
    if (!header) throw createError(404, 'Shipment not found');

    const [items, events, lines, installments, documents] = await Promise.all([
      repo.listShipmentItems(shipmentId),
      repo.listShipmentEvents(shipmentId),
      repo.listLineFulfilment(orderId),
      repo.listInstallments(orderId),
      /*
       * SELLER ONLY, for now.
       *
       * The paperwork is readable by both parties by design — it is what arrived with the goods
       * — but it is not shown to the customer yet. Withheld HERE rather than hidden in the
       * client: a list the response still carries is a list anyone can read.
       *
       * Opening it to the buyer is deleting this condition.
       */
      scope.side === 'seller'
        ? (documentsService?.listForShipment(shipmentId) ?? [])
        : [],
    ]);

    const dispatchedValue = lines.reduce(
      (total, line) => total + line.dispatchedQty * line.unitAmount,
      0,
    );
    // The GATE's shortfall, not raw arithmetic: under `on_delivery` nothing is being withheld, so
    // it is zero however far the money is behind (docs/28 §7.1).
    const coverageShortfall =
      header.releaseRule === 'before_dispatch'
        ? Math.max(0, dispatchedValue - header.amountPaid)
        : 0;

    const hasUnpaidInstallment = installments.some(
      (row) => row.status !== 'paid' && row.status !== 'cancelled',
    );

    return toShipmentDetail({
      header,
      items,
      events,
      documents,
      orderPayment: {
        releaseRule: header.releaseRule,
        amountPaid: header.amountPaid,
        dispatchedValue,
        coverageShortfall,
      },
      allowedActions:
        scope.side === 'seller'
          ? vendorActions(header.status)
          : customerActions(header.status, hasUnpaidInstallment),
    });
  };

  /**
   * Draft the next consignment against an order and allocate its quantity (docs/29 V3).
   *
   * The checks here are the ones that can be answered in context and in a sentence; the ones that
   * can RACE are re-made by the repository under its lock. That division is deliberate: a vendor
   * gets "this order is closed" immediately, and the invariant is still safe if the order closes
   * between this check and the insert.
   *
   * Creating a draft moves nothing on the order. `fulfilment_status` is derived from what has
   * shipped (D20) and a draft has shipped nothing, so the ladder belongs to the transition
   * endpoint — the only thing a draft changes is how much is left to allocate.
   */
  const createShipment = async (
    actor: OrderActor,
    orderId: string,
    input: CreateShipmentInput,
  ): Promise<ShipmentDetail> => {
    const { scope, membershipId } = actor;
    // The route is mounted on the vendor tree, but the side comes from the caller's membership,
    // so this is the check that actually holds — a customer reaching it fails closed.
    if (scope.side !== 'seller') {
      throw createError(403, 'Only the vendor on this order may create a consignment');
    }

    const header = await repo.findDetail(scope, orderId);
    // A cross-org id is a 404: the endpoint does not confirm an order it will not act on exists.
    if (!header) throw createError(404, 'Order not found', { code: 'ORDER_NOT_FOUND' });
    if (header.status !== 'open') {
      throw createError(
        409,
        `An order that is ${header.status} takes no new consignment`,
        {
          code: 'ORDER_NOT_OPEN',
        },
      );
    }

    // `shipment_items` is unique on (shipment_id, order_item_id), so a line sent twice would
    // otherwise surface as a constraint violation instead of a sentence naming the problem.
    const seen = new Set<string>();
    for (const item of input.items) {
      if (seen.has(item.orderItemId)) {
        throw createError(400, 'An order line appears more than once in items');
      }
      seen.add(item.orderItemId);
    }

    const packagings = await resolvePackagings(input.items);

    const { id } = await shipmentRepo.createShipment({
      orderId,
      projectId: header.projectId,
      orgId: header.buyerOrgId,
      sellerOrgId: header.sellerOrgId,
      membershipId,
      // Both addresses are required by the schema, so neither falls back to anything here.
      shipToSnapshot: toStoredAddress(input.shipTo),
      shipFromSnapshot: toStoredAddress(input.shipFrom),
      /*
       * Undefined where the client said nothing, so the column defaults decide (1 box,
       * `national`) rather than this layer repeating them. `totalWeightKg` goes to the driver as
       * a STRING: `numeric` has no exact double, and handing it a number is how a weight starts
       * rounding on its way in.
       */
      boxCount: input.boxCount,
      totalWeightKg: toWeightParam(input.totalWeightKg),
      shipmentType: input.shipmentType,
      transportMode: input.transportMode ?? undefined,
      note: input.note ?? null,
      items: input.items.map((item) => ({
        orderItemId: item.orderItemId,
        quantity: item.quantity,
        shippedMpnOrName: item.shippedMpnOrName ?? null,
        manufacturer: item.manufacturer ?? null,
        dateCode: item.dateCode ?? null,
        supplierPartNumber: item.supplierPartNumber ?? null,
        lotNumber: item.lotNumber ?? null,
        manufacturerLotCode: item.manufacturerLotCode ?? null,
        countryOfOrigin: item.countryOfOrigin ?? null,
        packaging: item.packagingId ? (packagings.get(item.packagingId) ?? null) : null,
      })),
    });

    // Re-read rather than assemble. The 201 body is then identical to the GET that follows it
    // (V5) because it IS that read — including `allowedActions`, which a hand-built response
    // would have to restate and could get wrong. One definition of the document.
    return getShipment(scope, orderId, id);
  };

  /**
   * Edit a consignment that has not left yet (docs/29 V6).
   *
   * Why a draft needs an editing endpoint at all: it is a working document. Cancel-and-recreate
   * looks equivalent and is not — it burns a shipment number and leaves a cancelled consignment
   * the customer can see, for what was a typo in a date code.
   *
   * `items` is a whole replacement. The ceiling is re-derived under the lock with THIS
   * consignment's own rows excluded, so re-sending the same quantity is not read as doubling it.
   */
  const updateShipment = async (
    actor: OrderActor,
    orderId: string,
    shipmentId: string,
    input: UpdateShipmentInput,
  ): Promise<ShipmentDetail> => {
    const { scope, membershipId } = actor;
    if (scope.side !== 'seller') {
      throw createError(403, 'Only the vendor on this order may edit a consignment');
    }

    // Proves the consignment exists AND belongs to this vendor on this order. The repository
    // re-checks the status under its lock; this one answers the caller in context.
    const existing = await repo.findShipmentDetail(scope, orderId, shipmentId);
    if (!existing) throw createError(404, 'Shipment not found');
    if (!isShipmentEditable(existing.status)) {
      throw createError(409, `A ${existing.status} consignment can no longer be edited`, {
        code: 'SHIPMENT_NOT_EDITABLE',
      });
    }

    /*
     * A LIVE CHALLAN FREEZES THE CONSIGNMENT (docs/40 §2).
     *
     * The challan stores no copy of the lines or the addresses — it prints them by reading this
     * consignment back — so editing one whose challan is already in a driver's hand would move
     * the ground under a document somebody is holding. The PDF would stay right and this record
     * would quietly stop agreeing with it.
     *
     * Cancelling the challan releases the consignment, which is also the only honest way to
     * correct a numbered document.
     */
    if (await documentsService?.isChallanIssued(shipmentId)) {
      throw createError(
        409,
        'A delivery challan has been issued for this consignment. Cancel it before editing.',
        { code: 'SHIPMENT_CHALLAN_ISSUED' },
      );
    }

    // An empty body would write an `updated` event recording that nothing changed.
    const touched =
      input.items !== undefined ||
      input.shipTo !== undefined ||
      input.shipFrom !== undefined ||
      input.boxCount !== undefined ||
      input.totalWeightKg !== undefined ||
      input.shipmentType !== undefined ||
      input.transportMode !== undefined ||
      input.note !== undefined;
    if (!touched) throw createError(400, 'Send at least one field to update');

    if (input.items) {
      const seen = new Set<string>();
      for (const item of input.items) {
        if (seen.has(item.orderItemId)) {
          throw createError(400, 'An order line appears more than once in items');
        }
        seen.add(item.orderItemId);
      }
    }

    const packagings = await resolvePackagings(input.items ?? []);

    await shipmentRepo.updateShipment({
      shipmentId,
      orderId,
      membershipId,
      items: input.items?.map((item) => ({
        orderItemId: item.orderItemId,
        quantity: item.quantity,
        shippedMpnOrName: item.shippedMpnOrName ?? null,
        manufacturer: item.manufacturer ?? null,
        dateCode: item.dateCode ?? null,
        supplierPartNumber: item.supplierPartNumber ?? null,
        lotNumber: item.lotNumber ?? null,
        manufacturerLotCode: item.manufacturerLotCode ?? null,
        countryOfOrigin: item.countryOfOrigin ?? null,
        packaging: item.packagingId ? (packagings.get(item.packagingId) ?? null) : null,
      })),
      // `undefined` stays undefined so the repository can tell "not mentioned" from "cleared".
      // Neither address can be cleared — the schema admits no null — so a sent one replaces it.
      shipToSnapshot:
        input.shipTo === undefined ? undefined : toStoredAddress(input.shipTo),
      shipFromSnapshot:
        input.shipFrom === undefined ? undefined : toStoredAddress(input.shipFrom),
      boxCount: input.boxCount,
      shipmentType: input.shipmentType,
      totalWeightKg:
        input.totalWeightKg === undefined
          ? undefined
          : toWeightParam(input.totalWeightKg),
      transportMode:
        input.transportMode === undefined ? undefined : (input.transportMode ?? null),
      note: input.note === undefined ? undefined : (input.note ?? null),
    });

    return getShipment(scope, orderId, shipmentId);
  };

  /**
   * Move a consignment along its lifecycle (docs/28 D19, §6).
   *
   * One endpoint for `ready` / `dispatch` / `deliver` / `return` / `cancel`, because the client
   * posts back the action name the server just handed it in `allowedActions`. The per-action body
   * is a discriminated union, so the shape and the action cannot disagree.
   *
   * Everything that can RACE is re-checked by the repository under its lock — the transition
   * itself, the hold, and the §7.1 coverage gate. This check is the one that answers the caller in
   * context, and it is derived from the same state table that decided what to advertise.
   */
  const transitionShipment = async (
    actor: OrderActor,
    orderId: string,
    shipmentId: string,
    input: TransitionShipmentInput,
  ): Promise<ShipmentDetail> => {
    const { scope, membershipId } = actor;
    if (scope.side !== 'seller') {
      throw createError(403, 'Only the vendor on this order may move a consignment');
    }

    const existing = await repo.findShipmentDetail(scope, orderId, shipmentId);
    if (!existing) throw createError(404, 'Shipment not found');
    if (!canTransition(input.action, existing.status)) {
      throw createError(
        409,
        `A ${existing.status} consignment cannot accept the '${input.action}' action`,
        {
          code: 'INVALID_SHIPMENT_TRANSITION',
          details: {
            from: existing.status,
            to: SHIPMENT_TRANSITION_TARGET[input.action],
          },
        },
      );
    }

    await shipmentRepo.transitionShipment({
      shipmentId,
      orderId,
      membershipId,
      action: input.action,
      boxCount: input.action === 'ready' ? input.boxCount : undefined,
      totalWeightKg:
        input.action === 'ready' ? toWeightParam(input.totalWeightKg) : undefined,
      shipmentType: input.action === 'ready' ? input.shipmentType : undefined,
      transportMode:
        input.action === 'ready' && input.transportMode !== undefined
          ? (input.transportMode ?? null)
          : undefined,
      carrier: input.action === 'dispatch' ? input.carrier : undefined,
      trackingNumber: input.action === 'dispatch' ? input.trackingNumber : undefined,
      trackingUrl: input.action === 'dispatch' ? (input.trackingUrl ?? null) : undefined,
      eWayBill: input.action === 'dispatch' ? (input.eWayBill ?? null) : undefined,
      challanNumber:
        input.action === 'dispatch' ? (input.challanNumber ?? null) : undefined,
      challanDate: input.action === 'dispatch' ? (input.challanDate ?? null) : undefined,
      vehicleNumber:
        input.action === 'dispatch' ? (input.vehicleNumber ?? null) : undefined,
      expectedDeliveryAt:
        input.action === 'dispatch' ? (input.expectedDeliveryAt ?? null) : undefined,
      receivedByName:
        input.action === 'deliver' ? (input.receivedByName ?? null) : undefined,
      reason:
        input.action === 'return' || input.action === 'cancel' ? input.reason : undefined,
      // Each action names its own timestamp; they all mean "when this happened", and these are
      // routinely recorded after the fact. A null (an empty date field on a form) is the same as
      // sending nothing: the repository falls back to now.
      occurredAt:
        (input.action === 'dispatch'
          ? input.dispatchedAt
          : input.action === 'deliver'
            ? input.deliveredAt
            : input.action === 'return'
              ? input.returnedAt
              : undefined) ?? undefined,
    });

    /*
     * The shipping label is produced on `ready` and produced AGAIN on `dispatch` (docs/46
     * decision 5 / 5a).
     *
     * `ready` is the first render: the boxes are packed, so `box_count` is settled and
     * `Box n of N` has an N. `dispatch` is the second, and it has to come AFTER the transition
     * above, because that is the statement that writes `carrier`, `trackingNumber`, `eWayBill`,
     * `challanNumber`, `challanDate` and `vehicleNumber` — the few things a courier label exists
     * to carry. Rendering before it would file a label permanently missing all of them.
     *
     * A TRIGGER, not a gate: dispatch is not held up by the label, and a render that fails is
     * logged inside `renderLabelsForTransition` rather than failing the move.
     */
    if (documentsService && (input.action === 'ready' || input.action === 'dispatch')) {
      // `scope.orgId` is the SELLER's: the guard at the top of this function refused any other
      // side, and the label is filed in the vendor's own documents.
      await documentsService.renderLabelsForTransition(
        scope.orgId,
        orderId,
        shipmentId,
        membershipId,
      );
    }

    return getShipment(scope, orderId, shipmentId);
  };

  /**
   * Record a tracking milestone by hand while no carrier feed exists (docs/29 V10).
   *
   * The checks here answer the caller in context; the status and the dispatch-time floor are
   * re-made by the repository under its lock, where a concurrent `deliver` could otherwise race.
   */
  const addShipmentEvent = async (
    actor: OrderActor,
    orderId: string,
    shipmentId: string,
    input: AddShipmentEventInput,
  ): Promise<ShipmentDetail> => {
    const { scope, membershipId } = actor;
    if (scope.side !== 'seller') {
      throw createError(403, 'Only the vendor on this order may record tracking');
    }

    const existing = await repo.findShipmentDetail(scope, orderId, shipmentId);
    if (!existing) throw createError(404, 'Shipment not found');
    if (!isShipmentInTransit(existing.status)) {
      throw createError(
        409,
        `A ${existing.status} consignment takes no tracking events — only a dispatched one does`,
        { code: 'SHIPMENT_NOT_IN_TRANSIT' },
      );
    }

    // A milestone reads sensibly without one; a note is nothing but its text.
    const description =
      input.description ??
      (input.code === 'note' ? null : MANUAL_EVENT_DEFAULT_DESCRIPTION[input.code]);
    if (!description) {
      throw createError(400, 'A note needs a description', {
        code: 'NOTE_DESCRIPTION_REQUIRED',
      });
    }

    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date();
    // A little grace for clock skew between the vendor's device and the server; beyond it, a
    // future scan is a typo, and accepting it would pin `trackingStatus` against every real scan
    // that follows.
    if (occurredAt.getTime() > Date.now() + CLOCK_GRACE_MS) {
      throw createError(400, 'A tracking event cannot be in the future', {
        code: 'EVENT_IN_FUTURE',
      });
    }

    await shipmentRepo.addShipmentEvent({
      shipmentId,
      membershipId,
      code: input.code,
      description,
      location: input.location ?? null,
      occurredAt,
    });

    return getShipment(scope, orderId, shipmentId);
  };

  /**
   * Correct the carrier details of a dispatched consignment (docs/29 V9).
   *
   * Separate from `updateShipment` on purpose: that one edits what is IN the box and closes at
   * dispatch; this one corrects how it is being CARRIED and opens at dispatch. One endpoint with a
   * per-field status rule would make the client learn which fields are editable when.
   */
  const updateShipmentTracking = async (
    actor: OrderActor,
    orderId: string,
    shipmentId: string,
    input: UpdateShipmentTrackingInput,
  ): Promise<ShipmentDetail> => {
    const { scope, membershipId } = actor;
    if (scope.side !== 'seller') {
      throw createError(403, 'Only the vendor on this order may correct carrier details');
    }

    const existing = await repo.findShipmentDetail(scope, orderId, shipmentId);
    if (!existing) throw createError(404, 'Shipment not found');
    if (!isShipmentInTransit(existing.status)) {
      throw createError(
        409,
        `A ${existing.status} consignment's carrier details can no longer be corrected — only a dispatched one's can`,
        { code: 'SHIPMENT_NOT_IN_TRANSIT' },
      );
    }

    const touched =
      input.carrier !== undefined ||
      input.trackingNumber !== undefined ||
      input.vehicleNumber !== undefined ||
      input.trackingUrl !== undefined ||
      input.eWayBill !== undefined ||
      input.expectedDeliveryAt !== undefined;
    if (!touched) throw createError(400, 'Send at least one field to update');

    await shipmentRepo.updateShipmentTracking({
      shipmentId,
      membershipId,
      carrier: input.carrier,
      trackingNumber: input.trackingNumber,
      vehicleNumber: input.vehicleNumber,
      trackingUrl: input.trackingUrl,
      eWayBill: input.eWayBill,
      expectedDeliveryAt: input.expectedDeliveryAt,
    });

    return getShipment(scope, orderId, shipmentId);
  };

  return {
    listOrders,
    getOrder,
    getShipment,
    createShipment,
    updateShipment,
    transitionShipment,
    addShipmentEvent,
    updateShipmentTracking,
  };
};

/**
 * What the caller may do to the ORDER itself. Only one action exists: the vendor creating the next
 * consignment (V3).
 *
 * Gated on there being something to create, not merely on who is asking. The published example
 * shows `["create_shipment"]` unconditionally, but an order with every unit already allocated —
 * or one that is closed, cancelled or expired — would then advertise a button V3 refuses with
 * `SHIPMENT_OVER_ALLOCATED` or `ORDER_NOT_OPEN`. The point of sending actions from the server is
 * that the client does not re-derive the state machine, so offering an impossible one defeats it.
 *
 * `remainingQtyOf` is shared with the response field rather than restated here: the button and the
 * number behind it must never disagree.
 *
 * A held order (`held_at`) still allows this — a hold refuses DISPATCH, not planning (docs/28 §3.3).
 */
const orderActions = (
  scope: OrderScope,
  header: OrderDetailHeaderRow,
  lines: OrderLineFulfilmentRow[],
): OrderFulfilmentDetail['allowedActions'] => {
  // A customer never creates shipments (docs/29 §12.5).
  if (scope.side !== 'seller') return [];
  // draft is not yet payable; closed / cancelled / expired are over.
  if (header.status !== 'open') return [];
  return lines.some((line) => remainingQtyOf(line) > 0) ? ['create_shipment'] : [];
};

/**
 * The VENDOR column of the action matrix (docs/29 §12.7) — the five `action` values the transition
 * endpoint accepts at this status, plus `edit` while the consignment is still mutable and
 * `update_tracking` (V9) / `add_event` (V10) while it is with the carrier.
 *
 * Deliberately omits `attach_document` (deferred, D15): an action list is only useful if every
 * entry is one the server will accept.
 *
 * `delivered` is the vendor's last stop — what happens next is the customer's inspection (C7), and
 * `received` / `returned` / `cancelled` are terminal for both sides.
 */
const vendorActions = (
  status: ShipmentDetail['status'],
): ShipmentDetail['allowedActions'] => [
  // DERIVED from the state machine rather than restated as a switch. What is advertised and what
  // the endpoints accept are now the same table, so the two cannot drift — which is the whole
  // point of the server sending actions at all.
  ...(isShipmentEditable(status) ? (['edit'] as const) : []),
  ...SHIPMENT_TRANSITION_ACTIONS.filter((action) => canTransition(action, status)),
  ...(isShipmentInTransit(status) ? (['update_tracking', 'add_event'] as const) : []),
];

/**
 * The customer column of the action matrix (docs/29 §12.7), as a function so the screen never has
 * to re-derive the state machine.
 *
 * `draft` and `ready_to_dispatch` are the vendor's to act on; `returned` and `cancelled` are over.
 * `pay_installment` appears wherever the schedule still has an unpaid row — it is the one action
 * that depends on the money rather than on the consignment.
 */
const customerActions = (
  status: ShipmentDetail['status'],
  hasUnpaidInstallment: boolean,
): ShipmentDetail['allowedActions'] => {
  const pay = hasUnpaidInstallment ? (['pay_installment'] as const) : [];
  switch (status) {
    case 'ready_to_dispatch':
      return [...pay];
    case 'dispatched':
      return ['report_issue', ...pay];
    case 'delivered':
      return ['receive', 'report_issue', ...pay];
    case 'received':
      return ['report_issue', ...pay];
    // draft — the vendor is still planning it; returned / cancelled — nothing left to do.
    default:
      return [];
  }
};

export type OrdersService = ReturnType<typeof createOrdersService>;
