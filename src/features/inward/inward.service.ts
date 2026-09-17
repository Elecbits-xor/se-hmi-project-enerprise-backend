import createError from 'http-errors';
import {
  toInward,
  toInwardDiscrepancy,
  toInwardLine,
  toInwardList,
} from './inward.dto.js';
import { inwardConflictOf } from './inward.repository.js';
import type { InwardRepository } from './inward.repository.js';
import type {
  AddInwardLineInput,
  CreateInwardDiscrepancyInput,
  CreateInwardInput,
  GateEntryInput,
  ListInwardsQuery,
  UpdateInwardDiscrepancyInput,
  UpdateInwardLineInput,
} from './inward.schema.js';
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

/**
 * Receiving business logic. Factory function + DI (no classes). Row -> response mapping lives
 * in the DTO module; this file is rules + orchestration.
 */
export const createInwardService = (deps: { repo: InwardRepository }) => {
  const { repo } = deps;

  /**
   * Record a delivery the org is expecting, by hand.
   *
   * There is nothing to cross-check. The body carries no reference to another table — the
   * sender is a typed name, not an org id — so every value either belongs to the caller's own
   * org or is a string. That is the reason this path takes no vendor, project or order link:
   * each would be a foreign key whose target `inwards` does NOT scope by org, so accepting one
   * would mean an ownership lookup here or a tenant leak. The dispatch path links them instead,
   * from rows it has already proved.
   */
  const create = async (
    data: CreateInwardInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Inward> => {
    try {
      const { inward, lines } = await repo.create(
        {
          orgId: ctx.orgId,
          vendorName: data.vendorName,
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
          materialKind: line.materialKind ?? null,
          unit: line.unit ?? null,
          expectedQty: line.expectedQty,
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

  /** One receipt with its lines and discrepancies. A cross-org id is a 404: the endpoint must not confirm that a
   *  row it will not return exists. */
  const get = async (orgId: string, id: string): Promise<Inward> => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    const [lines, discrepancies] = await Promise.all([
      repo.findLines(orgId, id),
      repo.findDiscrepancies(orgId, id),
    ]);
    return toInward(row, lines, discrepancies);
  };

  /**
   * A receipt whose lines may still be changed, or an error saying why not.
   *
   * `completed` means a GRN has been cut from these lines and `cancelled` means the receipt was
   * voided; editing either would change the basis of a document already issued, so both are 409
   * rather than 404 — the row exists, the action does not apply to it.
   */
  const editableInward = async (orgId: string, id: string) => {
    const row = await repo.findById(orgId, id);
    if (!row) throw createError(404, 'Inward not found', { code: 'INWARD_NOT_FOUND' });
    if (row.status === 'completed' || row.status === 'cancelled') {
      throw createError(409, `Cannot change the lines of a ${row.status} inward`, {
        code: 'INWARD_NOT_EDITABLE',
      });
    }

    /**
     * An ISSUED document freezes the lines it was cut from.
     *
     * Those lines are its basis: the labels quote them and the stock came from them, so changing one
     * afterwards would leave the receipt, the document and inventory disagreeing with no record of
     * which is right. A draft does not freeze anything — that is the state where cartons are opened
     * and counts corrected — and cancelling a document releases the lines again.
     */
    const live = await repo.findLiveGrn(orgId, id);
    if (live?.status === 'issued') {
      throw createError(
        409,
        `${live.grnNumber} has been issued from these lines. Cancel it to change them.`,
        { code: 'INWARD_LINES_FROZEN', details: live },
      );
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
      materialKind: data.materialKind ?? null,
      unit: data.unit ?? null,
      expectedQty: data.expectedQty ?? null,
      receivedQty: data.receivedQty ?? null,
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

    // `undefined` means "not in the body"; `null` means "clear it". Only keys actually sent are
    // merged, so an absent key keeps the stored value.
    const merged = { ...current, ...pickSent(data) };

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

    const updated = await repo.updateLine(orgId, id, lineId, pickSent(data));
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
  ): Promise<Inward> => {
    const updated = await repo.gateEntry(orgId, id, {
      // Server time by default: a client clock can be minutes out, and this timestamp is evidence.
      arrivedAt: data.arrivedAt ? new Date(data.arrivedAt) : new Date(),
      ...(data.vehicleNumber === undefined ? {} : { vehicleNumber: data.vehicleNumber }),
      ...(data.receivedCartonCount === undefined
        ? {}
        : { receivedCartonCount: data.receivedCartonCount }),
      ...(data.remarks === undefined ? {} : { remarks: data.remarks }),
    });

    if (updated) {
      const [lines, discrepancies] = await Promise.all([
        repo.findLines(orgId, id),
        repo.findDiscrepancies(orgId, id),
      ]);
      return toInward(updated, lines, discrepancies);
    }
    throw await transitionError(orgId, id, 'expected or in_progress');
  };

  /** Advance to `verified`, from `in_progress` only. */
  const verify = async (
    orgId: string,
    id: string,
    membershipId: string,
  ): Promise<Inward> => {
    const updated = await repo.verify(orgId, id, membershipId);
    if (updated) {
      const [lines, discrepancies] = await Promise.all([
        repo.findLines(orgId, id),
        repo.findDiscrepancies(orgId, id),
      ]);
      return toInward(updated, lines, discrepancies);
    }
    throw await transitionError(orgId, id, 'in_progress');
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
      resolvedByMembershipId: ctx.membershipId,
    });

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
    list,
    get,
    addLine,
    updateLine,
    gateEntry,
    verify,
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
