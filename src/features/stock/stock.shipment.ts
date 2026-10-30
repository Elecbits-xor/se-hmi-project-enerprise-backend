import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { ServiceType } from '../../shared/constants/constants.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import { createStockDemandRepository } from './stock.demand.repository.js';
import { createStockRepository } from './stock.repository.js';
import { createStockReservationRepository } from './stock.reservation.repository.js';
import { createStockService } from './stock.service.js';
import type { StockLeg } from './stock.types.js';

/**
 * Stock leaving with a vendor's consignment, and coming back if it is returned.
 *
 * Called by the shipment transition INSIDE its transaction, the way the dispatch writes the
 * buyer's expected receipt: the consignment moving and the shelf emptying are one change, so a
 * dispatch that cannot take its stock does not happen at all.
 *
 * WHICH LINES. Only parts the vendor keeps in inventory: a component line whose MPN matches one of
 * the vendor's items, by the same match the Stock check uses. A board or an assembly is built to
 * order, and a part the vendor never stocked was bought for the job — neither has a shelf to empty,
 * so those lines move no stock.
 */

/** One shipped line, as the dispatch reads it. */
export type ShippedLine = {
  shipmentItemId: string;
  quantity: number;
  shippedMpnOrName: string | null;
  name: string;
  serviceType: ServiceType | null;
  metadata: unknown;
};

/** The MPN a line asks for: what the vendor shipped, else what the order line was bought as. */
const mpnOf = (line: ShippedLine): string | null => {
  const shipped = line.shippedMpnOrName?.trim();
  if (shipped) return shipped;
  const ordered =
    line.metadata && typeof line.metadata === 'object'
      ? (line.metadata as Record<string, unknown>).mpn
      : undefined;
  return typeof ordered === 'string' && ordered.trim() ? ordered.trim() : null;
};

/**
 * Take a dispatched consignment's stocked parts off the shelf, and count them against the
 * project's reservations.
 *
 * Per item, under the item's lock (the same lock a reservation takes, so the two cannot race):
 *   1. The consignment may use this project's own reservation plus whatever nobody holds — never
 *      stock another project reserved. Short of that, the dispatch is refused.
 *   2. Pieces leave oldest expiry first, never from an expired lot.
 *   3. The project's reservation is used first: it drops by what shipped, and is marked
 *      `consumed` when nothing is left of it. Anything shipped beyond it came from free stock.
 *
 * One stock transaction for the whole consignment, keyed to it, so a retried dispatch posts once
 * and a return can find exactly what left.
 */
export const issueStockForShipment = async (
  tx: DbClient,
  input: {
    vendorOrgId: string;
    projectId: string | null;
    shipmentId: string;
    shipmentNumber: string;
    membershipId: string;
    lines: ShippedLine[];
    log?: Logger;
  },
): Promise<void> => {
  const { vendorOrgId, projectId, shipmentId, shipmentNumber, membershipId, log } = input;
  const stockRepo = createStockRepository(tx);
  const reservationRepo = createStockReservationRepository(tx);

  // Component lines with an MPN, matched to the vendor's own items in one query.
  const candidates = input.lines
    .filter((line) => line.serviceType === 'component_sourcing' && line.quantity > 0)
    .map((line) => ({ line, mpn: mpnOf(line) }))
    .filter((entry): entry is { line: ShippedLine; mpn: string } => entry.mpn !== null);
  if (candidates.length === 0) return;

  const matches = await createStockDemandRepository(tx).matchComponentsByMpn(
    vendorOrgId,
    [...new Set(candidates.map(({ mpn }) => normalizeMpn(mpn)))],
  );
  const itemByMpn = new Map(matches.map((match) => [match.mpnKey, match]));

  // What each stocked item ships in all: one consignment can carry an item on two lines.
  const perItem = new Map<string, { mpn: string; quantity: number }>();
  for (const { line, mpn } of candidates) {
    const item = itemByMpn.get(normalizeMpn(mpn));
    if (!item) continue;
    const entry = perItem.get(item.materialId) ?? { mpn, quantity: 0 };
    entry.quantity += line.quantity;
    perItem.set(item.materialId, entry);
  }
  if (perItem.size === 0) return;

  const legs: StockLeg[] = [];
  const consumed: { reservationId: string; from: number; to: number }[] = [];

  // A stable order, so two consignments locking the same items queue instead of deadlocking.
  for (const [materialId, { mpn, quantity }] of [...perItem.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    await reservationRepo.lockMaterial(vendorOrgId, materialId);
    const positions = await stockRepo.lockShippablePositions(vendorOrgId, materialId);
    const usable = positions.reduce(
      (sum, position) => sum + position.quantity - position.reservedQuantity,
      0,
    );
    const own = projectId
      ? await reservationRepo.findActive(vendorOrgId, materialId, projectId)
      : undefined;
    const [heldByOthers] = await reservationRepo.sumActiveByMaterial(
      vendorOrgId,
      [materialId],
      projectId ?? undefined,
    );
    // This project may ship its own reservation plus what nobody holds; never another project's.
    const shippable = Math.max(0, usable - (heldByOthers?.reserved ?? 0));
    if (quantity > shippable) {
      throw createError(
        409,
        `Not enough stock to ship ${mpn}: ${shippable} available, ${quantity} in this shipment.`,
        {
          code: 'SHIPMENT_STOCK_SHORT',
          details: { mpn, materialId, available: shippable, shipping: quantity },
        },
      );
    }

    // Oldest expiry first: take from each pile in turn until the quantity is met.
    let remaining = quantity;
    for (const position of positions) {
      if (remaining === 0) break;
      const take = Math.min(remaining, position.quantity - position.reservedQuantity);
      if (take <= 0) continue;
      legs.push({
        materialId,
        materialPackagingId: position.materialPackagingId,
        containerId: position.containerId,
        binId: position.binId,
        lotId: position.lotId,
        qualityState: 'available',
        quantity: -take,
      });
      remaining -= take;
    }

    if (own) {
      consumed.push({
        reservationId: own.id,
        from: own.quantity,
        to: Math.max(0, own.quantity - quantity),
      });
    }
  }

  await createStockService({ repo: stockRepo, db: tx, log }).postTransaction({
    orgId: vendorOrgId,
    reason: 'issue_to_project',
    sourceKind: 'shipment',
    sourceId: shipmentId,
    idempotencyKey: `shipment-dispatch:${shipmentId}`,
    note: `Shipped on ${shipmentNumber}`,
    membershipId,
    legs,
  });

  // The project's reservation is what the consignment used first.
  for (const { reservationId, from, to } of consumed) {
    const note = `Used ${from - to} for shipment ${shipmentNumber}`;
    if (to === 0) {
      await reservationRepo.close(vendorOrgId, reservationId, 'consumed', membershipId);
    } else {
      const row = await reservationRepo.findById(vendorOrgId, reservationId);
      await reservationRepo.update(vendorOrgId, reservationId, {
        quantity: to,
        note: row?.note ?? null,
        holdUntil: row?.holdUntil ?? null,
        updatedByMembershipId: membershipId,
      });
    }
    await reservationRepo.insertEvent({
      orgId: vendorOrgId,
      reservationId,
      action: 'consumed',
      quantityBefore: from,
      quantityAfter: to,
      note,
      membershipId,
    });
  }

  log?.info(
    {
      vendorOrgId,
      shipmentId,
      items: perItem.size,
      units: [...perItem.values()].reduce((sum, item) => sum + item.quantity, 0),
      reservationsUsed: consumed.length,
    },
    'stock issued for shipment',
  );
};

/**
 * A consignment that comes back: every piece goes back exactly where it left from — the same bin,
 * lot and form — as the reverse of its dispatch.
 *
 * Back as quality-cleared stock, because that is what left. Re-inspecting a return needs an
 * inspection for stock that did not arrive on a GRN, which does not exist yet. The reservation is
 * not restored: the vendor reserves again if the order still needs it.
 */
export const returnStockForShipment = async (
  tx: DbClient,
  input: {
    vendorOrgId: string;
    shipmentId: string;
    shipmentNumber: string;
    membershipId: string;
    log?: Logger;
  },
): Promise<void> => {
  const { vendorOrgId, shipmentId, shipmentNumber, membershipId, log } = input;
  const stockRepo = createStockRepository(tx);
  const issued = await stockRepo.listShipmentIssueLegs(vendorOrgId, shipmentId);
  // Nothing left the shelf on dispatch (no stocked parts), so nothing comes back.
  if (issued.length === 0) return;

  await createStockService({ repo: stockRepo, db: tx, log }).postTransaction({
    orgId: vendorOrgId,
    reason: 'return_from_project',
    sourceKind: 'shipment',
    sourceId: shipmentId,
    idempotencyKey: `shipment-return:${shipmentId}`,
    note: `Returned on ${shipmentNumber}`,
    membershipId,
    legs: issued.map((leg) => ({ ...leg, quantity: -leg.quantity })),
  });

  log?.info(
    {
      vendorOrgId,
      shipmentId,
      units: issued.reduce((sum, leg) => sum - leg.quantity, 0),
    },
    'stock returned from shipment',
  );
};
