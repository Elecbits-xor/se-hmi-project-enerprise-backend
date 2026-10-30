import createError from 'http-errors';
import type { Logger } from 'pino';
import {
  toInward,
  toInwardDiscrepancy,
  toInwardLine,
  toInwardList,
} from './inward.dto.js';
import { inwardConflictOf } from './inward.repository.js';
import type {
  InwardLineWithPart,
  GateDocumentWrite,
  InwardPhotoJoinedRow,
  InwardRepository,
} from './inward.repository.js';
import type {
  AddInwardLineInput,
  CreateInwardDiscrepancyInput,
  CreateInwardFromOrderInput,
  CreateInwardInput,
  GateEntryInput,
  ListInwardsQuery,
  UpdateInwardDiscrepancyInput,
  UpdateInwardLineInput,
} from './inward.schema.js';
import { presignGetUrl } from '../../shared/s3.js';
import type { DistributorCategoriesService } from '../distributor-categories/index.js';
import { createInwardLineCategoriesService } from './inward.line-categories.service.js';
import {
  UNITS_OF_MEASURE,
  type InwardPackageCondition,
} from '../../shared/constants/constants.js';
import type {
  Inward,
  InwardDiscrepancy,
  InwardLine,
  InwardList,
} from './inward.types.js';

/**
 * Resolve a filter boundary to an instant.
 *
 * A date with no time means the WHOLE day, and which instant that is depends on which end of
 * the range it is: `from=2026-09-22` starts at 00:00 and `to=2026-09-22` has to reach 23:59:59.999,
 * or a receipt expected that afternoon falls outside a range whose end names its own date. A
 * caller who supplies a time is taken at their word.
 */
const boundary = (value: string, end: 'from' | 'to'): Date => {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (!dateOnly) return new Date(value);
  return new Date(`${value}${end === 'from' ? 'T00:00:00.000Z' : 'T23:59:59.999Z'}`);
};

/** How a bad package condition reads in the discrepancy note the gate raises. */
/* The bucket is private, so a photo's stored URL cannot be shown as-is: each is signed into a
 * short-lived link per request. */
const signPhotos = (rows: InwardPhotoJoinedRow[]): Promise<InwardPhotoJoinedRow[]> =>
  Promise.all(
    rows.map(async (row) => ({
      ...row,
      location: row.fileKey ? await presignGetUrl(row.fileKey) : null,
    })),
  );

const PACKAGE_CONDITION_WORDS: Record<Exclude<InwardPackageCondition, 'good'>, string> = {
  damaged: 'damaged',
  wet: 'wet',
  opened: 'opened or tampered with',
};

/**
 * Receiving business logic. Factory function + DI (no classes). Row -> response mapping lives
 * in the DTO module; this file is rules + orchestration.
 */
/**
 * The part details an order item's frozen `metadata` snapshot may carry, as strings. The column is
 * untyped JSON, so anything that is not a non-empty string reads as absent.
 */
const metadataOf = (
  value: unknown,
): Partial<Record<'mpn' | 'manufacturer' | 'cpn' | 'msl' | 'rohsStatus', string>> => {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const text = (key: string): string | undefined =>
    typeof record[key] === 'string' && record[key] ? (record[key] as string) : undefined;
  return {
    mpn: text('mpn'),
    manufacturer: text('manufacturer'),
    cpn: text('cpn'),
    msl: text('msl'),
    rohsStatus: text('rohsStatus'),
  };
};

export const createInwardService = (deps: {
  repo: InwardRepository;
  /*
   * Only the one call receiving needs back from GRNs: resolving a note can release a GRN the
   * note was holding. Injected rather than imported because the GRN service already depends on
   * this feature's repository.
   */
  grnService?: {
    issueHeldDrafts: (
      orgId: string,
      inwardId: string,
      membershipId: string,
    ) => Promise<string[]>;
  };
  log?: Logger;
  /**
   * The distributor-category mapping, for a catalogued part's category on a receipt line. Absent
   * (scripts, other features' calls), a line shows the category it is ordered or held as, and a
   * part only known by its catalogue entry shows none.
   */
  distributorCategories?: Pick<DistributorCategoriesService, 'fileUnderMany'>;
}) => {
  const { repo, grnService, log, distributorCategories } = deps;

  const lineCategories = createInwardLineCategoriesService({
    inwardRepo: repo,
    distributorCategories,
  });

  /** Each line with the category it is, or will be, filed under. */
  const withCategories = async (
    orgId: string,
    rows: InwardLineWithPart[],
  ): Promise<InwardLineWithPart[]> => {
    const categories = await lineCategories.forRows(orgId, rows);
    return rows.map((row) => ({ ...row, category: categories.get(row.id) ?? null }));
  };

  /**
   * Record a delivery the org is expecting, by hand.
   *
   * ONE foreign reference is accepted, `orderId`, and it is the only thing in this body that
   * needs proving: everything else is either a string or the caller's own membership. It is
   * proved here rather than by the database, because `inwards.order_id` is a plain FK to
   * `orders.id` with no tenant predicate — Postgres is perfectly happy to store another org's
   * purchase order against this org's receipt. So the order is resolved through the org-scoped
   * lookup first, and the vendor and order links are then taken from the row that came back.
   *
   * The body does NOT get to name the vendor org, for the same reason it does not get to name
   * the order's owner: the two have to agree, and only the resolved order can say what they
   * agree on. `shipmentId` and `projectId` remain the dispatch path's, which links them from
   * rows it has already proved.
   */
  const create = async (
    data: CreateInwardInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Inward> => {
    /*
     * Scoped by the caller's org, which makes this the authorization boundary for the reference:
     * an order belonging to another org reads as absent and answers 404, so the endpoint never
     * confirms that a row it will not accept exists.
     */
    const order = data.orderId
      ? await repo.findOrderForInward(ctx.orgId, data.orderId)
      : undefined;

    if (data.orderId && !order) {
      throw createError(404, 'Purchase order not found', { code: 'ORDER_NOT_FOUND' });
    }

    try {
      const { inward, lines } = await repo.create(
        {
          orgId: ctx.orgId,
          vendorName: data.vendorName,
          // Both from the resolved order, never from the body. A caller able to set the vendor
          // independently of the PO could file a receipt whose order says the goods came from one
          // supplier and whose vendor column says another, and no later reader could tell which
          // was right. The order is the authority here, exactly as it is on `createFromOrder`.
          vendorOrgId: order?.sellerOrgId ?? null,
          orderId: order?.id ?? null,
          poNumber: data.poNumber ?? null,
          challanNumber: data.challanNumber ?? null,
          challanDate: data.challanDate ? new Date(data.challanDate) : null,
          // Zod validated the string as ISO-8601; the column is timestamptz, so it is handed
          // over as a Date rather than leaving the driver to interpret the text.
          expectedDeliveryAt: data.expectedDeliveryAt
            ? new Date(data.expectedDeliveryAt)
            : null,
          expectedCartonCount: data.expectedCartonCount ?? null,
          remarks: data.remarks ?? null,
          createdByMembershipId: ctx.membershipId,
        },
        // `?? []` rather than a required array: a receipt raised only to record that a delivery
        // is coming is legitimate, and the gate adds its lines when the cartons are open.
        (data.lines ?? []).map((line) => ({
          mpn: line.mpn ?? null,
          manufacturer: line.manufacturer ?? null,
          description: line.description ?? null,
          cpn: line.cpn ?? null,
          msl: line.msl ?? null,
          rohsStatus: line.rohsStatus ?? null,
          materialKind: line.materialKind ?? null,
          unit: line.unit ?? null,
          expectedQty: line.expectedQty,
          // `inward_lines_inward_order_fk` ties a line's order to its receipt's, so this is the
          // resolved order or nothing — it cannot be sourced separately from the header's copy.
          orderId: order?.id ?? null,
          orderItemId: line.orderItemId ?? null,
          remarks: line.remarks ?? null,
          // Stamped per line, not just on the receipt: the gate will append lines of its own,
          // and "who wrote this line" is then a different answer from "who raised the receipt".
          createdByMembershipId: ctx.membershipId,
        })),
      );

      return toInward(inward, lines, []);
    } catch (err) {
      // Should be unreachable — see `inwardConflictOf`. Named rather than swallowed so the one
      // case that can produce it (a restored counter) reads as a conflict, not a bug.
      if (inwardConflictOf(err) === 'inwardNumber') {
        throw createError(409, 'Receipt number already in use', {
          code: 'INWARD_NUMBER_CONFLICT',
        });
      }
      throw err;
    }
  };

  /**
   * Create an expected Inward receipt automatically from an existing Purchase Order.
   */
  const createFromOrder = async (
    orderId: string,
    input: CreateInwardFromOrderInput | undefined,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Inward> => {
    const order = await repo.findOrderForInward(ctx.orgId, orderId);
    if (!order) {
      throw createError(404, 'Purchase order not found', { code: 'ORDER_NOT_FOUND' });
    }

    // Only a live order has goods coming. A draft never checked out, and a cancelled or expired
    // one will not ship, so a receipt against them would wait at the gate forever.
    if (order.status !== 'open' && order.status !== 'closed') {
      log?.warn(
        { orgId: ctx.orgId, orderId, orderStatus: order.status },
        'inward from order refused: order is not live',
      );
      throw createError(
        409,
        `This purchase order is ${order.status}; nothing will arrive against it`,
        {
          code: 'ORDER_NOT_RECEIVABLE',
        },
      );
    }

    const seller = await repo.findOrg(order.sellerOrgId);
    const items = await repo.findOrderItemsForInward(orderId);
    if (!items.length) {
      throw createError(400, 'Purchase order has no items to receive', {
        code: 'ORDER_HAS_NO_ITEMS',
      });
    }

    /*
     * Each line expects only what is still OUTSTANDING: ordered, less cancelled, less what the
     * org's other live receipts for this order already expect (a dispatch receipt, or an earlier
     * click). Without this every click raised another receipt for the full order, and as variance
     * is worked out per receipt, the over-receipt was never flagged anywhere.
     */
    const created = await repo.createForOrder(
      {
        orgId: ctx.orgId,
        vendorOrgId: order.sellerOrgId,
        vendorName: seller?.name ?? 'Vendor',
        orderId: order.id,
        projectId: order.projectId ?? null,
        // The buyer's PO, frozen on the order at checkout — the same reference a dispatch
        // receipt carries. The order number is not a stand-in for it.
        poNumber: order.poNumber,
        challanNumber: input?.challanNumber ?? null,
        challanDate: input?.challanDate ? new Date(input.challanDate) : null,
        expectedDeliveryAt: input?.expectedDeliveryAt
          ? new Date(input.expectedDeliveryAt)
          : order.expiresAt
            ? new Date(order.expiresAt)
            : null,
        expectedCartonCount: input?.expectedCartonCount ?? null,
        remarks: input?.remarks ?? null,
        createdByMembershipId: ctx.membershipId,
        source: 'manual',
        kind: 'purchase',
      },
      (expectedByItem) =>
        items
          .map((item) => ({
            item,
            outstanding:
              item.quantity - item.cancelledQuantity - (expectedByItem.get(item.id) ?? 0),
          }))
          .filter(({ outstanding }) => outstanding > 0)
          .map(({ item, outstanding }) => {
            const metadata = metadataOf(item.metadata);
            return {
              orderId: order.id,
              orderItemId: item.id,
              mpn: metadata.mpn || item.name || null,
              manufacturer: metadata.manufacturer || null,
              description: item.description || item.name || null,
              cpn: metadata.cpn || null,
              msl: metadata.msl || null,
              rohsStatus: metadata.rohsStatus || null,
              materialKind: 'component' as const,
              // The order's unit when it is one a receipt line can carry, pieces otherwise.
              // Matched on the SYMBOL of the line's catalogue snapshot, which is what a person
              // reads next to a quantity. The catalogue is far wider than this enum — a line
              // ordered in metres has no receiving unit yet — so falling back is the rule here,
              // not the exception, exactly as it was when the column held loose text.
              unit: UNITS_OF_MEASURE.find((unit) => unit === item.uom?.symbol) ?? 'pcs',
              expectedQty: outstanding,
              remarks: null,
              createdByMembershipId: ctx.membershipId,
            };
          }),
    );

    if (!created) {
      log?.warn(
        { orgId: ctx.orgId, orderId },
        'inward from order refused: every item is already expected',
      );
      throw createError(
        409,
        'Every item on this purchase order is already expected on another receipt',
        { code: 'ORDER_ALREADY_EXPECTED' },
      );
    }

    log?.info(
      {
        orgId: ctx.orgId,
        orderId,
        inwardId: created.inward.id,
        lineCount: created.lines.length,
        orderItemCount: items.length,
      },
      'inward raised for the outstanding quantity on an order',
    );

    return toInward(created.inward, created.lines, []);
  };

  /**
   * One page of the org's receipts.
   *
   * Scoped by `orgId` from the caller's membership, never from the query, so no filter can widen
   * the set beyond the org they are a member of.
   */
  const list = async (orgId: string, query: ListInwardsQuery): Promise<InwardList> => {
    const { rows, total } = await repo.list(orgId, {
      q: query.q,
      status: query.status,
      source: query.source,
      kind: query.kind,
      expectedFrom: query.expectedFrom ? boundary(query.expectedFrom, 'from') : undefined,
      expectedTo: query.expectedTo ? boundary(query.expectedTo, 'to') : undefined,
      createdFrom: query.createdFrom ? boundary(query.createdFrom, 'from') : undefined,
      createdTo: query.createdTo ? boundary(query.createdTo, 'to') : undefined,
      sortBy: query.sortBy,
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
    });

    return toInwardList(rows, {
      total,
      limit: query.limit,
      offset: query.offset,
    });
  };

  /** One receipt with its lines, discrepancies and gate paperwork. A cross-org id is a 404: the
   *  endpoint must not confirm that a row it will not return exists. */
  const get = async (orgId: string, id: string): Promise<Inward> => {
    let row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    const [lines, discrepancies, papers, photos] = await Promise.all([
      repo.findLines(orgId, id).then((rows) => withCategories(orgId, rows)),
      repo.findDiscrepancies(orgId, id),
      repo.findDocuments(orgId, id),
      repo.findPhotos(orgId, id).then(signPhotos),
    ]);

    // If receipt was flagged as document mismatched, but has no open doc_mismatch discrepancies,
    // heal and update documentMatched to true
    if (row.documentMatched === false) {
      const hasOpenDocMismatch = discrepancies.some(
        (d) => d.category === 'doc_mismatch' && d.status === 'open',
      );
      if (!hasOpenDocMismatch) {
        const updated = await repo.setDocumentMatched(orgId, id, true);
        if (updated) row = updated;
      }
    }

    return toInward(row, lines, discrepancies, papers, photos);
  };

  /**
   * A receipt whose lines may still be changed, or an error saying why not.
   *
   * `completed` means every line is on a document and `cancelled` means the receipt was voided;
   * editing either would change the basis of something already issued, so both are 409 rather
   * than 404 — the row exists, the action does not apply to it.
   *
   * Freezing is NOT decided here. An issued document freezes the lines IT cites, which is a
   * question about one line rather than the whole receipt — see `updateLine`.
   */
  const editableInward = async (orgId: string, id: string) => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    if (row.status === 'completed' || row.status === 'cancelled') {
      throw createError(409, `Cannot change the lines of a ${row.status} inward`, {
        code: 'INWARD_NOT_EDITABLE',
      });
    }

    return row;
  };

  /** Append a line. The server assigns its number from the end of the series. */
  const addLine = async (
    orgId: string,
    id: string,
    data: AddInwardLineInput,
    membershipId: string,
  ): Promise<InwardLine> => {
    await editableInward(orgId, id);

    const line = await repo.addLine(orgId, id, {
      mpn: data.mpn ?? null,
      manufacturer: data.manufacturer ?? null,
      description: data.description ?? null,
      cpn: data.cpn ?? null,
      msl: data.msl ?? null,
      rohsStatus: data.rohsStatus ?? null,
      materialKind: data.materialKind ?? null,
      unit: data.unit ?? null,
      expectedQty: data.expectedQty ?? null,
      receivedQty: data.receivedQty ?? null,
      orderItemId: data.orderItemId ?? null,
      remarks: data.remarks ?? null,
      createdByMembershipId: membershipId,
    });

    return toInwardLine(line);
  };

  /**
   * Edit one line.
   *
   * The identity rules are checked against the MERGED row, not the patch: whether a cleared
   * description is legal depends on the `material_kind` already stored, so validating the body
   * alone would let a `pcb` line lose the only thing identifying it whenever the kind was not
   * resent. `inward_lines_has_identity` would then reject the write with a constraint name, which
   * is a 500 the caller cannot act on.
   */
  const updateLine = async (
    orgId: string,
    id: string,
    lineId: string,
    data: UpdateInwardLineInput,
  ): Promise<InwardLine> => {
    await editableInward(orgId, id);

    const current = await repo.findLine(orgId, id, lineId);
    if (!current)
      throw createError(404, 'Inward line not found', { code: 'LINE_NOT_FOUND' });

    /*
     * An ISSUED document freezes the lines it was cut from — THIS line, not the whole receipt.
     *
     * Such a line is that document's basis: the labels quote it and the stock came from it, so
     * changing it afterwards would leave the receipt, the document and inventory disagreeing with
     * no record of which is right. A draft freezes nothing — that is the state where cartons are
     * opened and counts corrected — and cancelling a document releases its lines again.
     */
    const issued = await repo.findIssuedGrnForLine(orgId, lineId);
    if (issued) {
      throw createError(
        409,
        `${issued.grnNumber} has been issued from this line. Cancel it to change the line.`,
        { code: 'INWARD_LINES_FROZEN', details: issued },
      );
    }

    // `undefined` means "not in the body"; `null` means "clear it". Only keys actually sent are
    // merged, so an absent key keeps the stored value.
    const sent = pickSent(data);

    // Part identity (materialKind, mpn, manufacturer) and expectedQty are immutable once an inward line is created.
    // Any such fields sent in payload are ignored so callers cannot overwrite what was promised.
    const { mpn, manufacturer, materialKind, expectedQty, ...updatable } = sent;

    const merged = { ...current, ...updatable };

    if (merged.materialKind === 'pcb') {
      if (merged.mpn) {
        throw createError(400, 'A pcb line carries no mpn — describe the board instead', {
          code: 'LINE_PCB_HAS_MPN',
        });
      }
      if (!merged.description) {
        throw createError(400, 'description is required for a pcb line', {
          code: 'LINE_PCB_NEEDS_DESCRIPTION',
        });
      }
    } else if (!merged.mpn && !merged.description) {
      throw createError(400, 'Either mpn or description is required', {
        code: 'LINE_NEEDS_IDENTITY',
      });
    }

    // Mirrors `inward_lines_has_a_quantity`: a line recording neither an expectation nor a count
    // says nothing at all.
    if (merged.expectedQty === null && merged.receivedQty === null) {
      throw createError(400, 'A line needs expectedQty or receivedQty', {
        code: 'LINE_NEEDS_QUANTITY',
      });
    }

    const updated = await repo.updateLine(orgId, id, lineId, updatable);
    if (!updated)
      throw createError(404, 'Inward line not found', { code: 'LINE_NOT_FOUND' });

    return toInwardLine(updated);
  };

  /**
   * Record arrival and advance to `in_progress`.
   *
   * The repository puts the permitted source statuses in its WHERE, so a null result means the row
   * is either absent or in a state this does not apply to. Re-read to tell the caller which.
   */
  const gateEntry = async (
    orgId: string,
    id: string,
    data: GateEntryInput,
    membershipId?: string,
  ): Promise<Inward> => {
    /*
     * EVERY PAPER THE GATE TICKED IS FILED, as an assertion with no file: the gate checks the
     * invoice, the challan and the PO against the cartons and hands the paper back with the driver,
     * so the row IS the evidence that the check happened, and by whom. Nothing is uploaded here: a
     * required file taught the gate to attach something, anything, to clear the field.
     *
     * The invoice and challan ticks used to be validated and then dropped, so a receipt could
     * never say its invoice had been checked.
     */
    const papers: GateDocumentWrite[] = [
      ...(data.invoiceVerified ? [{ kind: 'invoice' as const }] : []),
      ...(data.deliveryChallanVerified ? [{ kind: 'delivery_challan' as const }] : []),
      ...(data.purchaseOrderVerified ? [{ kind: 'purchase_order' as const }] : []),
    ].map((paper) => ({ ...paper, documentId: null, verified: true }));

    // Read before the write, so a re-save that keeps "damaged" does not raise a second note.
    const before = await repo.findById(orgId, id);

    /*
     * The warehouse is chosen at the gate: it is the building the truck is standing at, and every
     * stock posting for this receipt lands in its receiving bin. Nothing set it before, so receipts
     * could not post until an approver was asked for it at the bench.
     *
     * Once a GRN is issued its stock is in that building, so moving the receipt to another one
     * would split it across sites — refused rather than allowed silently.
     */
    if (data.warehouseId !== undefined) {
      if (!(await repo.findWarehouse(orgId, data.warehouseId))) {
        throw createError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
      }
      if (
        before?.warehouseId &&
        before.warehouseId !== data.warehouseId &&
        (await repo.hasIssuedGrn(orgId, id))
      ) {
        throw createError(
          409,
          'This receipt already has an issued GRN in another warehouse, so its warehouse cannot change',
          { code: 'INWARD_WAREHOUSE_LOCKED' },
        );
      }
    }

    const updated = await repo.gateEntry(
      orgId,
      id,
      {
        // Server time by default: a client clock can be minutes out, and this timestamp is
        // evidence.
        arrivedAt: data.arrivedAt ? new Date(data.arrivedAt) : new Date(),
        // Sent only when the gate noted one, so a courier drop does not overwrite a plate
        // recorded on an earlier save with an empty string.
        ...(data.vehicleNumber === undefined
          ? {}
          : { vehicleNumber: data.vehicleNumber }),
        ...(data.challanNumber === undefined
          ? {}
          : { challanNumber: data.challanNumber }),
        ...(data.receivedCartonCount === undefined
          ? {}
          : { receivedCartonCount: data.receivedCartonCount }),
        documentMatched: data.documentMatched ?? true,
        ...(data.remarks === undefined ? {} : { remarks: data.remarks }),
        // Same rule as the plate: only what the gate actually sent, so a re-save from a form
        // that never showed a field does not wipe it.
        ...(data.vehicleType === undefined ? {} : { vehicleType: data.vehicleType }),
        ...(data.driverName === undefined ? {} : { driverName: data.driverName }),
        ...(data.driverPhone === undefined ? {} : { driverPhone: data.driverPhone }),
        ...(data.packageCondition === undefined
          ? {}
          : { packageCondition: data.packageCondition }),
        ...(data.warehouseId === undefined ? {} : { warehouseId: data.warehouseId }),
      },
      papers,
      membershipId,
      data.photos,
    );

    if (updated) {
      // Only when the papers TURN mismatched, like the damage note below: re-saving a form that
      // still says "mismatch" raised a fresh discrepancy every time.
      if (
        data.documentMatched === false &&
        data.documentMismatchReason &&
        before?.documentMatched !== false
      ) {
        await repo.createDiscrepancy(orgId, id, {
          category: 'doc_mismatch',
          affectedQty: null,
          remarks: data.documentMismatchReason,
          createdByMembershipId: membershipId ?? null,
        });
      }

      /*
       * Damage seen at the gate is recorded as a discrepancy there and then, before the goods
       * are ours: found later in the store it is far harder to put on the vendor or transporter.
       * Only when the condition CHANGES to a bad one, so re-saving the same form adds nothing.
       */
      const condition = data.packageCondition;
      if (condition && condition !== 'good' && before?.packageCondition !== condition) {
        await repo.createDiscrepancy(orgId, id, {
          category: 'damage',
          affectedQty: null,
          remarks: `Packages arrived ${PACKAGE_CONDITION_WORDS[condition]} at the gate.`,
          createdByMembershipId: membershipId ?? null,
        });
      }

      const [lines, discrepancies, storedPapers, photos] = await Promise.all([
        repo.findLines(orgId, id).then((rows) => withCategories(orgId, rows)),
        repo.findDiscrepancies(orgId, id),
        repo.findDocuments(orgId, id),
        repo.findPhotos(orgId, id).then(signPhotos),
      ]);
      return toInward(updated, lines, discrepancies, storedPapers, photos);
    }
    throw await transitionError(orgId, id, 'expected or in_progress');
  };

  /**
   * Record a discrepancy against an inward receipt or one of its lines.
   */
  const addDiscrepancy = async (
    ctx: { orgId: string; membershipId: string },
    inwardId: string,
    data: CreateInwardDiscrepancyInput,
  ): Promise<InwardDiscrepancy> => {
    const inward = await repo.findById(ctx.orgId, inwardId);
    if (!inward) {
      throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    }

    if (inward.status === 'completed' || inward.status === 'cancelled') {
      throw createError(409, `Cannot record discrepancy on a ${inward.status} inward`, {
        code: 'INWARD_NOT_EDITABLE',
      });
    }

    if (data.inwardLineId) {
      const line = await repo.findLine(ctx.orgId, inwardId, data.inwardLineId);
      if (!line) {
        throw createError(404, 'Inward line not found', {
          code: 'INWARD_LINE_NOT_FOUND',
        });
      }
    }

    const row = await repo.createDiscrepancy(ctx.orgId, inwardId, {
      inwardLineId: data.inwardLineId,
      category: data.category,
      affectedQty: data.affectedQty,
      remarks: data.remarks,
      immediateActionTaken: data.immediateActionTaken,
      createdByMembershipId: ctx.membershipId,
    });

    return toInwardDiscrepancy(row);
  };

  /**
   * List all discrepancies for an inward receipt.
   */
  const listDiscrepancies = async (
    orgId: string,
    inwardId: string,
  ): Promise<InwardDiscrepancy[]> => {
    const inward = await repo.findById(orgId, inwardId);
    if (!inward) {
      throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    }
    const rows = await repo.findDiscrepancies(orgId, inwardId);
    return rows.map(toInwardDiscrepancy);
  };

  /**
   * Update discrepancy status (e.g. resolve it) or edit remarks.
   */
  const updateDiscrepancy = async (
    ctx: { orgId: string; membershipId: string },
    inwardId: string,
    discrepancyId: string,
    data: UpdateInwardDiscrepancyInput,
  ): Promise<InwardDiscrepancy> => {
    const inward = await repo.findById(ctx.orgId, inwardId);
    if (!inward) {
      throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    }

    const existing = await repo.findDiscrepancyById(ctx.orgId, inwardId, discrepancyId);
    if (!existing) {
      throw createError(404, 'Discrepancy not found', { code: 'DISCREPANCY_NOT_FOUND' });
    }

    const updated = await repo.updateDiscrepancy(ctx.orgId, inwardId, discrepancyId, {
      status: data.status,
      remarks: data.remarks,
      disposition: data.disposition,
      resolutionRemarks: data.resolutionRemarks,
      resolvedByMembershipId: ctx.membershipId,
    });

    if (data.status === 'resolved') {
      const discrepancies = await repo.findDiscrepancies(ctx.orgId, inwardId);
      const hasOpenDocMismatch = discrepancies.some(
        (d) => d.category === 'doc_mismatch' && d.status === 'open',
      );
      if (!hasOpenDocMismatch && inward.documentMatched === false) {
        await repo.setDocumentMatched(ctx.orgId, inwardId, true);
      }

      // Closing the last note can be what completes the receipt, so the status is re-derived
      // here as well as on the receiving side. Without it a fully counted receipt would sit at
      // "In Progress" forever because nothing touched it after the note was resolved.
      await repo.refreshReceivingStatus(ctx.orgId, inwardId);

      // A GRN held by the mismatches flagged on its cartons is issued once nothing holds it. The
      // note is resolved either way: a draft that fails to issue here keeps its manual Issue.
      if (grnService) {
        try {
          await grnService.issueHeldDrafts(ctx.orgId, inwardId, ctx.membershipId);
        } catch (err) {
          log?.error(
            { err, orgId: ctx.orgId, inwardId, discrepancyId },
            'note resolved but releasing its held grns failed',
          );
        }
      }
    }

    return toInwardDiscrepancy(updated!);
  };

  /** Separate "no such row" from "wrong state", which an atomic conditional update cannot. */
  const transitionError = async (orgId: string, id: string, expected: string) => {
    const row = await repo.findById(orgId, id);
    if (!row) return createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    return createError(409, `Inward is ${row.status}; this action needs ${expected}`, {
      code: 'INWARD_WRONG_STATE',
    });
  };

  return {
    create,
    createFromOrder,
    list,
    get,
    addLine,
    updateLine,
    gateEntry,
    addDiscrepancy,
    listDiscrepancies,
    updateDiscrepancy,
  };
};

/** Only the keys the caller actually sent, so an omitted field is left alone and an explicit
 *  null clears it. */
const pickSent = <T extends object>(patch: T): T =>
  Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as T;

export type InwardService = ReturnType<typeof createInwardService>;
