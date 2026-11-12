import type { DbClient } from '../../db/client.js';
import { logger } from '../../config/logger.js';
import type {
  BomType,
  MaterialKind,
  ServiceType,
  UnitOfMeasure,
} from '../../shared/constants/constants.js';
import {
  createInwardRepository,
  type NewDispatchInwardLine,
} from './inward.repository.js';

/**
 * The bridge from a vendor's dispatch to the buyer's expected receipt.
 *
 * When a vendor dispatches, the buyer should already see the consignment coming — with the
 * vendor's declared lines and quantities — instead of typing the whole delivery in by hand when
 * the truck arrives. This module turns the shipment the OMS just dispatched into an `inwards`
 * row in `expected`, inside the dispatch's own transaction.
 *
 * Its counterpart is `orders.shipment.repository.transitionShipment`, which owns the shipment and
 * order tables and therefore does the reading; this module owns the receipt tables and does the
 * writing. Neither reaches into the other's tables — the rows cross the boundary as plain data.
 */

/** One dispatched line, as the orders side reads it out of `shipment_items ⋈ order_items`. */
export type DispatchedLine = {
  shipmentItemId: string;
  orderItemId: string;
  quantity: number;
  shippedMpnOrName: string | null;
  manufacturer: string | null;
  /**
   * What the reel's label said at dispatch — the vendor's own lot, the MANUFACTURER's lot, and
   * the date code. All three travel together because they are one label.
   */
  lotNumber: string | null;
  manufacturerLotCode: string | null;
  dateCode: string | null;
  /** The ordered line's title — the identity a board or a built product arrives under. */
  name: string;
  serviceType: ServiceType | null;
};

export type DispatchReceiptInput = {
  /** The BUYER — `shipments.org_id`. The receipt belongs to whoever is receiving. */
  orgId: string;
  /** The SELLER — `shipments.seller_org_id`. Its name is read and stamped onto the receipt. */
  vendorOrgId: string;
  /**
   * The BOM kind, for a sourcing project — null for the other three, which have no BOM.
   *
   * On the input rather than on each line because a shipment ships one project, so every line
   * shares it. It decides whether a line was bought BY PART NUMBER: electrical and mechanical
   * BOMs were, `other` was not (a material is bought by name).
   */
  bomType: BomType | null;
  shipmentId: string;
  /** The consignment's readable number — `SHP/2026-27/0035` — stamped onto the receipt so it can
   *  name its own consignment without a join. */
  shipmentNumber: string;
  orderId: string;
  /** The project the consignment belongs to. The column has existed on `inwards` since it was
   *  created and dispatch simply never passed it, so 16 of 17 dispatch receipts have none. */
  projectId: string | null;
  /**
   * The buyer's PO number for this order, frozen on the order at checkout, and the reference the
   * gate matches the delivery against.
   *
   * The order number is deliberately NOT a fallback. One column that holds a PO on some rows and
   * an order number on others is a column a gate clerk cannot read: they cannot tell whether the
   * string in front of them is a PO to look up in their own system or an id of ours. The receipt
   * already stores `order_id`, so the order number is one join away whenever a screen wants it.
   *
   * Null therefore means the order genuinely has no PO — an anomaly worth seeing, and nearly
   * unreachable since every order was backfilled and checkout stamps every new one.
   */
  poNumber: string | null;
  /** The vendor's delivery challan, as recorded at dispatch — what the gate checks the paper against. */
  challanNumber: string | null;
  /** The vehicle or LR number, as recorded at dispatch — the registration the gate reads off the
   *  truck. Was typed at the gate until the consignment started carrying it. */
  vehicleNumber: string | null;
  challanDate: Date | null;
  expectedDeliveryAt: Date | null;
  expectedCartonCount: number | null;
  lines: DispatchedLine[];
};

/**
 * The unit a received line is counted in.
 *
 * `order_items.uom` is a snapshot of the platform's UOM catalogue, while the receiving enum
 * accepts only `pcs` and `panel` — so this cannot be a copy, and copying would fail the insert
 * and roll the whole dispatch back. (It could not be one before either, when the order line held
 * the literal `'NoS'`.)
 *
 * Everything maps to `pcs`, including fabrication. The quantity being carried across is
 * `shipment_items.quantity`, which counts the same things the order line counts — boards, not
 * panels — so labelling a fab line `panel` would describe the number as something it is not.
 * `panel` stays for a receipt whose line is genuinely counted in panels, which today only a
 * human entering a manual receipt can know.
 */
const RECEIVING_UNIT: UnitOfMeasure = 'pcs';

/**
 * What kind of material this is, for the inspection checklist that will be picked later.
 *
 * Nullable on purpose: assembly and box build are neither a component nor a bare board, and
 * forcing them into one would put an assembled product in front of the wrong checklist. A null
 * is the honest answer, and receiving must not block on a taxonomy.
 */
const materialKindFor = (serviceType: ServiceType | null): MaterialKind | null => {
  if (serviceType === 'component_sourcing') return 'component';
  if (serviceType === 'pcb_fabrication') return 'pcb';
  return null;
};

/** What the vendor declared shipped — an MPN or a product name — with a blank or
 *  whitespace-only entry treated as none at all. */
const shippedMpnOrNameOf = (line: DispatchedLine): string | null =>
  line.shippedMpnOrName?.trim() || null;

/**
 * Write the expected receipt for a dispatch. Returns the receipt's id, or undefined when none
 * was written — which is not an error, and never fails the dispatch.
 *
 * **Runs inside the caller's transaction**, so the receipt and the dispatch land together: a
 * receipt with no dispatch, or a dispatch with no receipt, are both states nothing can repair
 * automatically.
 *
 * Which is exactly why the write is wrapped in a SAVEPOINT. In Postgres any failed statement
 * poisons the whole transaction, so without one, a constraint this code got wrong would take the
 * vendor's dispatch down with it — receiving breaking the outbound flow. With it, the receipt
 * rolls back alone and the dispatch commits; the miss is loud in the log rather than fatal.
 *
 * Two cases resolve before the write and cost nothing:
 *   - no lines — a dispatch with nothing in it is a bug upstream, and an empty receipt would
 *     only be noise at the gate;
 *   - a receipt already exists — `uq_inwards_shipment` makes that true at most once, and a
 *     re-run is a no-op rather than a failure.
 */
export const createDispatchReceipt = async (
  tx: DbClient,
  input: DispatchReceiptInput,
): Promise<string | undefined> => {
  if (input.lines.length === 0) {
    logger.warn(
      { shipmentId: input.shipmentId, orderId: input.orderId },
      'dispatch has no items — no receipt created',
    );
    return undefined;
  }

  const repo = createInwardRepository(tx);
  if (await repo.findIdByShipment(input.shipmentId)) return undefined;

  // Two lookups the receipt needs, run together:
  //
  //   - the sender's NAME, stamped beside its id. A receipt is a document about a delivery that
  //     happened, so it should read back the name the goods arrived under without a join, and
  //     without changing meaning the day that org renames itself.
  //   - the CATALOGUE match for each shipped MPN: its `component_id`, so the part is linked to the
  //     global catalogue rather than matched on MPN text alone, and its RoHS status, which the
  //     shipment does not carry. A miss leaves both null — receiving must never block on the
  //     catalogue.
  //   - the MOISTURE LEVEL THE VENDOR STATED on the offer each line was bought from, which beats
  //     the catalogue's classification of the same MPN: the gate decides whether to bake before a
  //     bag is opened, and what was promised for THIS stock is the answer that matters.
  const [vendorName, catalogue, quotedMsl] = await Promise.all([
    repo.findOrgName(input.vendorOrgId),
    repo.findComponentsByMpn(
      input.lines.flatMap((line) => {
        const mpn = shippedMpnOrNameOf(line);
        return mpn ? [mpn] : [];
      }),
    ),
    repo.findQuotedMslByOrderItem(input.lines.map((line) => line.orderItemId)),
  ]);

  /*
   * Was this shipment's project bought by part number? Per shipment, not per line: one project
   * ships per consignment, so the BOM kind is the same for every line in it.
   *
   * Per-project rather than per-line is a known imprecision — an electrical BOM may hold a
   * consumable. The signal that would catch it is the offer's own MPN, which the order line
   * does not carry today (`metadata.mpn` is read by `stock.shipment.ts` and written by nobody).
   */
  const isPartLine = input.bomType === 'electrical' || input.bomType === 'mechanical';

  const lines: NewDispatchInwardLine[] = input.lines.map((line) => {
    const materialKind = materialKindFor(line.serviceType);
    const shippedMpnOrName = shippedMpnOrNameOf(line);
    const match = shippedMpnOrName ? catalogue.get(shippedMpnOrName) : undefined;
    return {
      shipmentId: input.shipmentId,
      shipmentItemId: line.shipmentItemId,
      orderId: input.orderId,
      orderItemId: line.orderItemId,
      componentId: match?.id ?? null,
      /*
       * ONLY A PART GETS AN MPN. The column means manufacturer part number, so nothing that is
       * not bought by one may be written into it — and three of the four services are not.
       *
       * A board has no MPN: its identity is the description below, and the arrival files it in
       * inventory by that name. An assembly or a box build ships one product named after the
       * project, which is a name and not a part number. A sourcing project on an `other` BOM
       * ships materials bought by name too — "Isopropyl alcohol 99%, 5 L" has none.
       *
       * What is left is a sourcing line on an electrical or mechanical BOM, and only then is
       * `shipped_mpn_or_name` an MPN. Everything else carries its identity in `description`,
       * and `inward_lines_has_identity` is satisfied by `order_item_id` regardless, so nulling
       * this loses nothing: `iqc.repository.ts` already coalesces to the description.
       *
       * `componentId` above is unaffected — it matches on the shipped value directly, before
       * this decision, so a part in an `other` BOM still links to the catalogue.
       */
      mpn: isPartLine ? (shippedMpnOrName ?? line.name) : null,
      manufacturer: line.manufacturer,
      // The identity a PCB or a built product arrives under, and the fallback for anything with
      // no MPN. `inward_lines_has_identity` is satisfied by `order_item_id` regardless.
      description: line.name,
      /**
       * Stamped from the shipment line, never typed here. This is what the VENDOR declared when
       * the consignment left; what the gate reads off the label when it arrives is the GRN's own
       * record. Keeping them apart is what makes a mismatch between the two visible — a single
       * column would let the second reading quietly erase the first.
       */
      lotNumber: line.lotNumber,
      manufacturerLotCode: line.manufacturerLotCode,
      dateCode: line.dateCode,
      rohsStatus: match?.rohsStatus ?? null,
      /**
       * The moisture level: WHAT THE VENDOR QUOTED first, the catalogue's classification second.
       *
       * The shipment does not carry it, so it has to be inherited — and the two candidates are
       * not equal. The vendor's figure is a claim about the stock actually being sent, recorded
       * on the offer this line was bought from (a PI/PO is an agreement, so the claim is part of
       * it). The catalogue's is a classification of the MPN, which an alternate part or a reel
       * stored dry can differ from. The gate decides whether to bake before a bag is opened, so
       * the promise about this consignment outranks the general fact about the part.
       *
       * Both can be absent — only `component_sourcing` lines have an offer at all, and not every
       * part is classified — and a null still means nobody knows. The gate can type over it
       * either way.
       *
       * This keeps the earlier reversal of note 52 §1 D-D (leaving the column to the gate alone)
       * and only improves where the value comes from.
       */
      msl: quotedMsl.get(line.orderItemId) ?? match?.msl ?? null,
      materialKind,
      unit: RECEIVING_UNIT,
      expectedQty: line.quantity,
    };
  });

  await tx.query('SAVEPOINT dispatch_receipt');
  try {
    const { inward } = await repo.createFromDispatch(
      {
        orgId: input.orgId,
        vendorOrgId: input.vendorOrgId,
        vendorName,
        shipmentId: input.shipmentId,
        shipmentNumber: input.shipmentNumber,
        orderId: input.orderId,
        projectId: input.projectId,
        poNumber: input.poNumber,
        challanNumber: input.challanNumber,
        challanDate: input.challanDate,
        vehicleNumber: input.vehicleNumber,
        expectedDeliveryAt: input.expectedDeliveryAt,
        expectedCartonCount: input.expectedCartonCount,
      },
      lines,
    );
    await tx.query('RELEASE SAVEPOINT dispatch_receipt');
    logger.info(
      {
        inwardId: inward.id,
        inwardNumber: inward.inwardNumber,
        shipmentId: input.shipmentId,
        lineCount: lines.length,
      },
      'expected receipt created from dispatch',
    );
    return inward.id;
  } catch (err) {
    await tx.query('ROLLBACK TO SAVEPOINT dispatch_receipt');
    logger.error(
      { err, shipmentId: input.shipmentId, orderId: input.orderId },
      'could not create the expected receipt — the dispatch still stands',
    );
    return undefined;
  }
};
