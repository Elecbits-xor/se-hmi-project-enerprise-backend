import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  type InwardDiscrepancyRow,
  type InwardDocumentRow,
  type InwardLineRow,
  type InwardPhotoRow,
  type InwardRow,
  components,
  documents,
  globalMslLevels,
  grnLines,
  grns,
  materials,
  inwardDiscrepancies,
  inwardDiscrepancyNumberSequences,
  inwardDocuments,
  inwardLines,
  inwardNumberSequences,
  inwardPhotos,
  inwards,
  orders,
  bomQuoteOffers,
  orderItems,
  organizations,
  sourcingProjects,
  bomLineItems,
  bomQuoteLines,
  materialCategories,
  warehouses,
} from '../../db/schema/index.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type {
  BomType,
  InwardDiscrepancyCategory,
  InwardDiscrepancyStatus,
  InwardDocumentKind,
  InwardKind,
  InwardPackageCondition,
  InwardPhotoKind,
  InwardSource,
  InwardStatus,
  InwardVehicleType,
  MaterialItemType,
  ServiceType,
} from '../../shared/constants/constants.js';

/** Receiving data access — the only place this feature touches the DB. */

/**
 * One paper as the gate wants it filed. `documentId` is null only for `purchase_order`, which the
 * table's CHECK enforces; `verified` is the gate's assertion rather than a stamp, because who and
 * when are the repository's to write.
 */
export type GateDocumentWrite = {
  kind: InwardDocumentKind;
  documentId: string | null;
  verified: boolean;
};

/** A gate photo as the gate sends it; who took it is the repository's to write. */
export type GatePhotoWrite = { documentId: string; kind: InwardPhotoKind };

/** A gate photo plus the two fields its link needs. */
export type InwardPhotoJoinedRow = InwardPhotoRow & {
  filename: string | null;
  location: string | null;
  // The bucket is private, so the service signs this into a short-lived link.
  fileKey: string | null;
};

/** A gate document plus the two fields the "view" link needs, both null for the PO. */
export type InwardDocumentJoinedRow = InwardDocumentRow & {
  filename: string | null;
  location: string | null;
};

/** A receipt row plus the two roll-ups the list renders, computed in SQL. */
export type InwardSummaryRow = InwardRow & {
  lineCount: number;
  expectedQtyTotal: number;
  discrepancyCount: number;
  hasOpenDiscrepancies: boolean;
};

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

/**
 * What the service may supply for a manual receipt — and nothing else, by TYPE.
 *
 * A `Pick` rather than an `Omit`: the columns this path must not write outnumber the ones it
 * may, and listing what is allowed states the rule directly instead of leaving it to be
 * inferred from a long list of exclusions. It also fails the right way as the table grows — a
 * new column is unwritable here until somebody adds it deliberately.
 *
 * Why the rest are absent: `inwardNumber`/`inwardNumberKey` are allocated below from the org's
 * counter; `source`, `status` and `kind` are this function's own statement about what it is
 * doing; `shipmentId`/`orderId`/`projectId` belong to the dispatch path, which links them from
 * records it already holds; the gate and verification fields are set by later transitions, by
 * different people.
 *
 * Zod already rejects each of these at the boundary. That is one boundary — a repository that
 * would happily accept `{ status: 'completed' }` leaves the guarantee resting on nobody
 * calling it that way.
 */
export type NewInward = Pick<
  typeof inwards.$inferInsert,
  | 'orgId'
  | 'vendorName'
  | 'vendorOrgId'
  | 'orderId'
  | 'shipmentId'
  | 'projectId'
  | 'poNumber'
  | 'challanNumber'
  | 'challanDate'
  | 'expectedDeliveryAt'
  | 'expectedCartonCount'
  | 'remarks'
  | 'createdByMembershipId'
> & {
  source?: InwardSource;
  kind?: InwardKind;
};

/**
 * What the service supplies for one expected line. Same `Pick` discipline as above.
 *
 * `inwardId`, `orgId` and `lineNo` are absent because the repository sets them: the first two
 * from the receipt it just inserted, and `lineNo` from the array's position, so a caller cannot
 * hand two lines the same number or attach a line to another org's receipt.
 *
 * `receivedQty` is absent because this path records an EXPECTATION. What was actually in the
 * carton is the gate's to write, and letting a create claim it would let a receipt be born
 * already counted.
 */
export type NewInwardLine = Pick<
  typeof inwardLines.$inferInsert,
  | 'mpn'
  | 'manufacturer'
  | 'description'
  | 'cpn'
  | 'msl'
  | 'rohsStatus'
  | 'materialKind'
  | 'unit'
  | 'expectedQty'
  | 'orderId'
  | 'orderItemId'
  | 'shipmentId'
  | 'shipmentItemId'
  | 'remarks'
  | 'createdByMembershipId'
>;

/**
 * What the DISPATCH path supplies — the columns a manual receipt may not set, and none of the
 * ones it sets for itself.
 *
 * The mirror image of `NewInward` above: this path knows the consignment, the order and the
 * sender because it is reading them off the shipment being dispatched, and it knows nothing a
 * person at the gate would type (remarks). The challan is not an exception: it is the VENDOR's
 * paper, recorded by the vendor at dispatch, so it arrives with the shipment like the PO number.
 *
 * `createdByMembershipId` is absent because `inwards_dispatch_has_no_author` requires it to be
 * null — a null author is what MEANS "the system did this", and letting the caller pass the dispatching member's id would erase the
 * distinction between a receipt that appeared and one somebody typed.
 */
export type NewDispatchInward = Pick<
  typeof inwards.$inferInsert,
  | 'orgId'
  | 'vendorOrgId'
  | 'vendorName'
  | 'shipmentId'
  | 'shipmentNumber'
  | 'orderId'
  | 'projectId'
  | 'poNumber'
  | 'challanNumber'
  | 'challanDate'
  | 'vehicleNumber'
  | 'expectedDeliveryAt'
  | 'expectedCartonCount'
>;

/**
 * One expected line from a dispatch. Wider than `NewInwardLine` by exactly the links a manual
 * line cannot have: which shipment item and which order line it came from, and the catalogue
 * row it resolved to. Those links are what later lets the count be reported back to the vendor.
 *
 * `receivedQty` is absent for the same reason it is absent from `NewInwardLine` — this records
 * an expectation, and what was in the carton is the gate's to write.
 */
export type NewDispatchInwardLine = Pick<
  typeof inwardLines.$inferInsert,
  | 'shipmentId'
  | 'shipmentItemId'
  | 'orderId'
  | 'orderItemId'
  | 'componentId'
  | 'mpn'
  | 'manufacturer'
  | 'description'
  | 'lotNumber'
  | 'manufacturerLotCode'
  | 'dateCode'
  | 'msl'
  | 'rohsStatus'
  | 'materialKind'
  | 'unit'
  | 'expectedQty'
>;

/** What the catalogue knows about a shipped MPN, for the receipt line it lands on. */
export type CatalogueMatch = {
  id: string;
  rohsStatus: string | null;
  /** The moisture level's display name — 'MSL 3' — or null when the part has none classified. */
  msl: string | null;
};

/** How many digits a generated receipt number is padded to — INW-000001. Six carries an org
 *  to a million receipts before the width changes, and a fixed width is what makes the
 *  numbers sort lexically the way they sort numerically. Same choice as IPN_PAD. */
const INWARD_NUMBER_PAD = 6;
const DISCREPANCY_NUMBER_PAD = 5;

/** Which of the feature's uniqueness rules a write collided on. */
export type InwardConflict = 'inwardNumber';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error.
 *
 * Only one member today, and it should be unreachable: receipt numbers come from a counter
 * that only moves forward and no endpoint accepts one. Kept as the backstop for the case
 * that WOULD collide — a counter rolled back by a restore, handing out a number an existing
 * receipt already holds. Better a named 409 than a 500.
 */
export const inwardConflictOf = (err: unknown): InwardConflict | undefined => {
  const pg = pgErrorOf(err);
  if (pg?.code !== UNIQUE_VIOLATION) return undefined;
  if (pg.constraint?.includes('inward_number')) return 'inwardNumber';
  return undefined;
};

/**
 * Allocate the org's next receipt number — atomic, gap-free, concurrency-safe.
 *
 * Upserts the org's counter row, creating it at 1 on first use and bumping `next_value`
 * under a row lock after, which serializes concurrent allocations for the same org. Mirrors
 * `allocateInternalPartNumber` in inventory.repository.ts.
 *
 * Takes the transaction rather than the pool on purpose: the number is allocated in the SAME
 * transaction that inserts the receipt, so a rollback releases it and the series never gains
 * a hole for a receipt that was never created.
 */
const allocateInwardNumber = async (tx: DbClient, orgId: string): Promise<string> => {
  const [row] = await tx.orm
    .insert(inwardNumberSequences)
    .values({ orgId, nextValue: 1 })
    .onConflictDoUpdate({
      target: inwardNumberSequences.orgId,
      // Keep the prefix set on first insert; just bump the counter.
      set: {
        nextValue: sql`${inwardNumberSequences.nextValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({
      value: inwardNumberSequences.nextValue,
      prefix: inwardNumberSequences.prefix,
    });

  return `${row.prefix}${String(row.value).padStart(INWARD_NUMBER_PAD, '0')}`;
};

/**
 * Gap-free sequential discrepancy note allocation: DISC-YYYY-00001.
 * Partitioned per org and per calendar year.
 *
 * Exported for the GRN repository, which files a carton's mismatch notes in the same transaction
 * as the carton so the document can never be issued in the gap between the two writes.
 */
export const allocateDiscrepancyNumber = async (
  tx: DbClient,
  orgId: string,
): Promise<string> => {
  const year = new Date().getFullYear();
  const [row] = await tx.orm
    .insert(inwardDiscrepancyNumberSequences)
    .values({ orgId, year, nextValue: 1, prefix: 'DISC-' })
    .onConflictDoUpdate({
      target: [
        inwardDiscrepancyNumberSequences.orgId,
        inwardDiscrepancyNumberSequences.year,
      ],
      set: {
        nextValue: sql`${inwardDiscrepancyNumberSequences.nextValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({
      value: inwardDiscrepancyNumberSequences.nextValue,
      prefix: inwardDiscrepancyNumberSequences.prefix,
      year: inwardDiscrepancyNumberSequences.year,
    });

  return `${row.prefix}${row.year}-${String(row.value).padStart(DISCREPANCY_NUMBER_PAD, '0')}`;
};

/**
 * A receipt line as the detail reads it: the stock code its MPN matches, and the BOM type of the
 * sourcing project the receipt belongs to (null when it belongs to none).
 */
export type InwardLineWithPart = InwardLineRow & {
  materialCode?: string | null;
  bomType?: BomType | null;
  // What the line's category is worked out from (see inward.category.ts). Absent on a row
  // written and returned straight back, which has none of these joins.
  categoryFacts?: InwardLineCategoryFacts;
  // The answer, filled in by the service from the facts.
  category?: { code: string; name: string } | null;
};

/**
 * Where a receipt line's category comes from, read along the same joins: the inventory item it
 * already is, else what it was ordered as (the order line's service, and for a sourcing order the
 * BOM line's category), else its catalogue part's distributor category. The catalogue part is the
 * one the line links to, or for a line typed in by hand, the one its MPN names.
 */
export type InwardLineCategoryFacts = {
  materialItemType: MaterialItemType | null;
  materialSpecs: unknown;
  serviceType: ServiceType | null;
  lineCategory: {
    code: string;
    name: string;
    itemType: MaterialItemType;
    status: string;
  } | null;
  componentId: string | null;
  componentCategory: string | null;
  distributorCategoryId: string | null;
};

/**
 * Receipt lines with what they are: the org's own code for the part, the project's BOM kind, and
 * the facts their category is worked out from. Left joins throughout: a manual line has no order
 * line, and a line nobody has received has no inventory item yet.
 */
const readLines = async (
  db: DbClient,
  where: SQL | undefined,
): Promise<InwardLineWithPart[]> => {
  const rows = await db.orm
    .select({
      line: inwardLines,
      materialCode: materials.materialCode,
      materialItemType: materials.itemType,
      materialSpecs: materials.specs,
      bomType: sourcingProjects.bomType,
      serviceType: orderItems.serviceType,
      lineCategoryCode: materialCategories.code,
      lineCategoryName: materialCategories.name,
      lineCategoryItemType: materialCategories.itemType,
      lineCategoryStatus: materialCategories.status,
      componentId: components.id,
      componentCategory: components.category,
      distributorCategoryId: components.distributorCategoryId,
    })
    .from(inwardLines)
    .leftJoin(
      materials,
      and(
        eq(materials.orgId, inwardLines.orgId),
        sql`lower(trim(${inwardLines.mpn})) = lower(${materials.specs}->>'mpn')`,
      ),
    )
    .innerJoin(inwards, eq(inwards.id, inwardLines.inwardId))
    // The receipt's project, when it is a sourcing project: its BOM type decides whether a
    // component-sourced line is shown as Mechanical or Other. No row for any other project.
    .leftJoin(
      sourcingProjects,
      and(
        eq(sourcingProjects.id, inwards.projectId),
        eq(sourcingProjects.orgId, inwards.orgId),
      ),
    )
    // What it was ordered as: the order line, and for a sourcing order the BOM line it was
    // quoted for (order item -> quoted offer -> quote line -> BOM line) with its category.
    .leftJoin(orderItems, eq(orderItems.id, inwardLines.orderItemId))
    .leftJoin(
      bomQuoteOffers,
      and(
        eq(orderItems.refType, 'bom_quote_offer'),
        eq(bomQuoteOffers.id, orderItems.refId),
      ),
    )
    .leftJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
    .leftJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
    .leftJoin(
      materialCategories,
      eq(materialCategories.id, bomLineItems.materialCategoryId),
    )
    // The linked catalogue part, else the one the line's MPN names: a line typed in by hand carries
    // no link, and IQC files it by MPN, so this shows the category it will arrive as. `mpn_key` is
    // the unique normalised MPN (trimmed, lower-case), so this matches one part at most.
    .leftJoin(
      components,
      or(
        eq(components.id, inwardLines.componentId),
        and(
          isNull(inwardLines.componentId),
          sql`${components.mpnKey} = lower(trim(${inwardLines.mpn}))`,
        ),
      ),
    )
    .where(where)
    .orderBy(asc(inwardLines.lineNo));

  return rows.map((r) => ({
    ...r.line,
    materialCode: r.materialCode ?? null,
    bomType: r.bomType ?? null,
    categoryFacts: {
      materialItemType: r.materialItemType ?? null,
      materialSpecs: r.materialSpecs ?? null,
      serviceType: r.serviceType ?? null,
      lineCategory:
        r.lineCategoryCode &&
        r.lineCategoryName &&
        r.lineCategoryItemType &&
        r.lineCategoryStatus
          ? {
              code: r.lineCategoryCode,
              name: r.lineCategoryName,
              itemType: r.lineCategoryItemType,
              status: r.lineCategoryStatus,
            }
          : null,
      componentId: r.componentId ?? null,
      componentCategory: r.componentCategory ?? null,
      distributorCategoryId: r.distributorCategoryId ?? null,
    },
  }));
};

/**
 * Write a receipt at `expected` and its lines inside the caller's transaction. Shared by the
 * manual create and the purchase-order create, which differ only in what they check first.
 */
const insertInward = async (
  tx: DbClient,
  values: NewInward,
  lines: NewInwardLine[],
): Promise<{ inward: InwardRow; lines: InwardLineRow[] }> => {
  const inwardNumber = await allocateInwardNumber(tx, values.orgId);
  const isDispatch = values.source === 'dispatch';

  const [inward] = await tx.orm
    .insert(inwards)
    .values({
      ...values,
      inwardNumber,
      // Generated numbers are already normalized, but the key is derived the same way a
      // user-supplied one would be, so the two paths cannot disagree about what the
      // uniqueness is computed from.
      inwardNumberKey: inwardNumber.trim().toLowerCase(),
      source: values.source ?? 'manual',
      status: 'expected',
      kind: values.kind ?? 'purchase',
      createdByMembershipId: isDispatch ? null : (values.createdByMembershipId ?? null),
    })
    .returning();

  // Numbered from the array's position, 1-based to satisfy `inward_lines_line_no_positive`.
  // Assigned here rather than accepted, so the `(inward_id, line_no)` unique cannot be hit
  // by a body that repeats a number — and a line added at the gate later continues the
  // series from MAX(line_no) rather than colliding with it.
  const created = lines.length
    ? await tx.orm
        .insert(inwardLines)
        .values(
          lines.map((line, index) => ({
            ...line,
            inwardId: inward.id,
            orgId: inward.orgId,
            lineNo: index + 1,
            createdByMembershipId: isDispatch
              ? null
              : (line.createdByMembershipId ?? null),
          })),
        )
        .returning()
    : [];

  return { inward, lines: created };
};

export const createInwardRepository = (db: DbClient) => ({
  /**
   * One page of the org's receipts, newest first by default, with the count matching the same
   * filters so a client can paginate honestly.
   *
   * Two queries in parallel rather than a window function: the count has no ORDER BY, LIMIT or
   * roll-up subqueries to compute, so running it separately is cheaper than carrying
   * `count(*) over ()` through the sorted, limited row set.
   *
   * Every filter is optional and composed with `and`, which ignores `undefined` — so an absent
   * parameter adds no predicate rather than a `WHERE true` the planner has to see through.
   */
  list: async (
    orgId: string,
    opts: {
      q?: string;
      status?: InwardStatus;
      source?: InwardSource;
      kind?: InwardKind;
      expectedFrom?: Date;
      expectedTo?: Date;
      createdFrom?: Date;
      createdTo?: Date;
      sortBy: 'createdAt' | 'expectedDeliveryAt' | 'inwardNumber';
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: InwardSummaryRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    /**
     * The two roll-ups, as correlated scalar subqueries.
     *
     * Built with the query builder rather than written as one `sql` template, and that is not a
     * style choice. Inside a raw template drizzle renders a Column WITHOUT its table qualifier,
     * so `where ${inwardLines.inwardId} = ${inwards.id}` comes out as
     * `where "inward_id" = "id"` — and inside the subquery an unqualified `"id"` resolves to
     * `inward_lines.id`, not the outer receipt. The predicate becomes
     * `inward_lines.inward_id = inward_lines.id`, which is never true, so every count silently
     * returned 0. `eq()` in the builder emits `"inward_lines"."inward_id" = "inwards"."id"`,
     * which is the correlation actually intended.
     */
    const lineCount = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`count(*)::int` })
      .from(inwardLines)
      .where(eq(inwardLines.inwardId, inwards.id))}, 0)`;
    // Sums what was PROMISED, which is all a receipt in `expected` knows. Received quantity is
    // null until the gate counts, and summing it here would read as "nothing arrived".
    const expectedQtyTotal = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`sum(${inwardLines.expectedQty})::int` })
      .from(inwardLines)
      .where(eq(inwardLines.inwardId, inwards.id))}, 0)`;
    const discrepancyCount = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`count(*)::int` })
      .from(inwardDiscrepancies)
      .where(eq(inwardDiscrepancies.inwardId, inwards.id))}, 0)`;
    const hasOpenDiscrepancies = sql<boolean>`coalesce(${db.orm
      .select({
        value: sql<boolean>`bool_or(${inwardDiscrepancies.status} = 'open')`,
      })
      .from(inwardDiscrepancies)
      .where(eq(inwardDiscrepancies.inwardId, inwards.id))}, false)`;

    const scope = and(
      eq(inwards.orgId, orgId),
      // The receipt number or the vendor name: the two things printed on the paperwork a
      // person is holding. `likePattern` escapes wildcards so a literal % matches a %.
      opts.q
        ? or(
            ilike(inwards.inwardNumber, likePattern(opts.q)),
            ilike(inwards.vendorName, likePattern(opts.q)),
          )
        : undefined,
      opts.status ? eq(inwards.status, opts.status) : undefined,
      opts.source ? eq(inwards.source, opts.source) : undefined,
      opts.kind ? eq(inwards.kind, opts.kind) : undefined,
      // A receipt with no expected date is excluded by either bound, which is correct: it
      // cannot be shown to fall inside a window it has no position in.
      opts.expectedFrom ? gte(inwards.expectedDeliveryAt, opts.expectedFrom) : undefined,
      opts.expectedTo ? lte(inwards.expectedDeliveryAt, opts.expectedTo) : undefined,
      opts.createdFrom ? gte(inwards.createdAt, opts.createdFrom) : undefined,
      opts.createdTo ? lte(inwards.createdAt, opts.createdTo) : undefined,
    );

    const sortColumn = {
      createdAt: inwards.createdAt,
      expectedDeliveryAt: inwards.expectedDeliveryAt,
      inwardNumber: inwards.inwardNumberKey,
    }[opts.sortBy];

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          ...getTableColumns(inwards),
          lineCount,
          expectedQtyTotal,
          discrepancyCount,
          hasOpenDiscrepancies,
        })
        .from(inwards)
        .where(scope)
        // `id` is the unique tiebreaker: created_at can tie, and with offset paging a
        // non-unique sort key can skip or duplicate rows across pages. Same reason the
        // inventory list carries one.
        .orderBy(dir(sortColumn), dir(inwards.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(inwards)
        .where(scope),
    ]);

    return { rows, total };
  },
  /**
   * Set the arrival fields, file the gate paperwork, and move the row to `in_progress`.
   *
   * The permitted statuses are part of the WHERE rather than read and then written, so the
   * transition is atomic under concurrency and cannot move a row backwards from a later state.
   * Undefined means no row matched, which the service maps to a 409.
   *
   * `in_progress` is permitted as a source as well as the target: re-sending corrected values is
   * the same operation, not a different one.
   *
   * ONE transaction with the documents, because the gate slip and the assertion written from the
   * papers are a single statement about one truck. Splitting them would let a crash leave a
   * receipt recorded as arrived with no record of what the gate actually checked.
   *
   * `documents` is the FULL desired set, not a patch: a kind absent from it has its row removed,
   * because the screen that calls this opens pre-filled with what is already attached, so an
   * omission there means the gate took the paper off the receipt. The one kind that can never be
   * absent is the invoice, which the schema requires.
   */
  gateEntry: async (
    orgId: string,
    id: string,
    values: {
      arrivedAt: Date;
      vehicleNumber?: string | null;
      challanNumber?: string | null;
      receivedCartonCount?: number | null;
      documentMatched?: boolean | null;
      remarks?: string | null;
      vehicleType?: InwardVehicleType | null;
      driverName?: string | null;
      driverPhone?: string | null;
      packageCondition?: InwardPackageCondition | null;
      warehouseId?: string;
    },
    papers: GateDocumentWrite[],
    membershipId?: string | null,
    // Undefined leaves the stored photos alone; an array (even empty) is the full new set.
    photos?: GatePhotoWrite[],
  ): Promise<InwardRow | undefined> =>
    db.transaction(async (tx) => {
      const rows = await tx.orm
        .update(inwards)
        .set({ ...values, status: 'in_progress', updatedAt: new Date() })
        .where(
          and(
            eq(inwards.id, id),
            eq(inwards.orgId, orgId),
            inArray(inwards.status, ['expected', 'in_progress']),
          ),
        )
        .returning();

      const updated = rows[0];
      // No row matched: the receipt is past the gate or not ours. Return before writing any
      // paperwork, so a refused transition cannot leave documents attached to it.
      if (!updated) return undefined;

      const now = new Date();
      for (const paper of papers) {
        /*
         * An existing verification is KEPT rather than re-stamped (the coalesce below): correcting
         * a carton count an hour later must not silently reassign who checked the invoice. Only a
         * row going from unverified to verified takes this actor's name.
         */
        const stamp =
          paper.verified && membershipId
            ? { verifiedAt: now, verifiedByMembershipId: membershipId }
            : { verifiedAt: null, verifiedByMembershipId: null };

        await tx.orm
          .insert(inwardDocuments)
          .values({
            orgId,
            inwardId: id,
            kind: paper.kind,
            documentId: paper.documentId,
            createdByMembershipId: membershipId ?? null,
            ...stamp,
          })
          .onConflictDoUpdate({
            target: [inwardDocuments.inwardId, inwardDocuments.kind],
            set: {
              // A tick carries no file; it must not detach a scan filed earlier on this row.
              documentId: sql`coalesce(${paper.documentId}::uuid, ${inwardDocuments.documentId})`,
              verifiedAt: paper.verified
                ? sql`coalesce(${inwardDocuments.verifiedAt}, ${now})`
                : null,
              verifiedByMembershipId: paper.verified
                ? sql`coalesce(${inwardDocuments.verifiedByMembershipId}, ${membershipId ?? null})`
                : null,
              updatedAt: now,
            },
          });
      }

      /*
       * A paper the gate UNticked stops being verified. A row that is only a tick goes; a row that
       * carries a scanned file keeps the file and loses its stamp — deleting it would throw away the
       * scan, which is evidence of what arrived whether or not today's gate re-checked it.
       *
       * `notInArray` with an empty list is a tautology in SQL rather than a no-op, so the empty case
       * is spelled out.
       */
      const kept = papers.map((paper) => paper.kind);
      const unticked = and(
        eq(inwardDocuments.inwardId, id),
        eq(inwardDocuments.orgId, orgId),
        kept.length > 0 ? notInArray(inwardDocuments.kind, kept) : sql`true`,
      );
      await tx.orm
        .delete(inwardDocuments)
        .where(and(unticked, isNull(inwardDocuments.documentId)));
      await tx.orm
        .update(inwardDocuments)
        .set({ verifiedAt: null, verifiedByMembershipId: null, updatedAt: now })
        .where(unticked);

      /*
       * Photos are replaced as a set, in the same transaction: drop the ones the gate removed,
       * keep the rest (so their author and time stay), add the new ones. A file from another
       * company fails the composite FK and rolls the whole save back.
       */
      if (photos) {
        const keptIds = photos.map((photo) => photo.documentId);
        await tx.orm
          .delete(inwardPhotos)
          .where(
            and(
              eq(inwardPhotos.inwardId, id),
              eq(inwardPhotos.orgId, orgId),
              keptIds.length > 0
                ? notInArray(inwardPhotos.documentId, keptIds)
                : sql`true`,
            ),
          );
        if (photos.length > 0) {
          await tx.orm
            .insert(inwardPhotos)
            .values(
              photos.map((photo) => ({
                orgId,
                inwardId: id,
                kind: photo.kind,
                documentId: photo.documentId,
                createdByMembershipId: membershipId ?? null,
              })),
            )
            .onConflictDoUpdate({
              target: [inwardPhotos.inwardId, inwardPhotos.documentId],
              set: { kind: sql`excluded.kind` },
            });
        }
      }

      return updated;
    }),

  /**
   * Re-derive the receipt's status from what has actually been received.
   *
   *   every line counted AND no open note  -> completed
   *   anything still counting or unresolved -> verified   (shown as "In Progress")
   *
   * Derived rather than stepped: the two facts that decide it — cartons and notes — are written
   * by other endpoints, so a status set at the moment of one write would be stale the moment the
   * other happened. Recomputing means the row cannot disagree with its own children.
   *
   * ONE statement, so two concurrent writers cannot both read "one line left" and both skip the
   * completion. Only a receipt already past the gate moves: `expected` has nothing to count yet,
   * and `cancelled` is terminal.
   */
  refreshReceivingStatus: async (
    orgId: string,
    inwardId: string,
  ): Promise<InwardRow | undefined> => {
    const rows = await db.orm
      .update(inwards)
      .set({
        // Cast explicitly: a CASE of string literals is `text`, which Postgres will not assign
        // to an enum column.
        /*
         * A line is finished when the QUANTITY is in, not merely when it has been touched.
         *
         * Presence alone was the old test, and it stranded every partial delivery: one carton of
         * 150 against a line expecting 300 made the line "covered", the receipt went `completed`,
         * and `completed` is what the detail screen disables its Add carton on — so the missing
         * 150 could never be booked against a receipt that was still short.
         *
         * The escape hatch is a RESOLVED SHORTAGE note on the line. That is how a short ship the
         * vendor will never make good gets accepted and closed out; without it a shortfall holds
         * the receipt at `verified`, which is exactly the state that keeps it workable. Only a
         * shortage note closes the gap: resolving a damage or mislabel note settles that problem,
         * not the missing quantity, and counting it froze receipts that were still short.
         *
         * `>=` rather than `=` so an over-receipt also counts as finished; the surplus is the
         * variance column's business, not a reason to hold the receipt open.
         */
        status: sql`(CASE
          WHEN EXISTS (
            SELECT 1 FROM ${inwardLines} l
            WHERE l.inward_id = ${inwardId}
              AND COALESCE((
                SELECT SUM(gl.received_qty)
                FROM ${grnLines} gl
                JOIN ${grns} g ON g.id = gl.grn_id
                WHERE gl.inward_line_id = l.id AND g.status <> 'cancelled'
              ), 0) < l.expected_qty
              AND NOT EXISTS (
                SELECT 1 FROM ${inwardDiscrepancies} d
                WHERE d.inward_line_id = l.id
                  AND d.status = 'resolved'
                  AND d.category = 'shortage'
              )
          ) THEN 'verified'
          WHEN EXISTS (
            SELECT 1 FROM ${inwardDiscrepancies} d
            WHERE d.inward_id = ${inwardId} AND d.status = 'open'
          ) THEN 'verified'
          ELSE 'completed'
        END)::inward_status`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inwards.id, inwardId),
          eq(inwards.orgId, orgId),
          inArray(inwards.status, ['in_progress', 'verified', 'completed']),
        ),
      )
      .returning();
    return rows[0];
  },

  /**
   * The gate paperwork on one receipt, newest kind order irrelevant — the screen renders three
   * fixed slots and looks each up by kind.
   *
   * LEFT joined to `documents` so one read carries the filename and URL the "view" link needs.
   * Left rather than inner because `purchase_order` has no file by construction, and an inner
   * join would silently drop exactly the row that proves the PO was checked.
   */
  /** The gate's photos for a receipt, oldest first, with the file's name and link. */
  findPhotos: async (orgId: string, inwardId: string): Promise<InwardPhotoJoinedRow[]> =>
    db.orm
      .select({
        ...getTableColumns(inwardPhotos),
        filename: documents.filename,
        location: documents.filelocation,
        fileKey: documents.filekey,
      })
      .from(inwardPhotos)
      .leftJoin(documents, eq(documents.id, inwardPhotos.documentId))
      .where(and(eq(inwardPhotos.inwardId, inwardId), eq(inwardPhotos.orgId, orgId)))
      .orderBy(asc(inwardPhotos.createdAt)),

  findDocuments: async (
    orgId: string,
    inwardId: string,
  ): Promise<InwardDocumentJoinedRow[]> =>
    db.orm
      .select({
        ...getTableColumns(inwardDocuments),
        filename: documents.filename,
        location: documents.filelocation,
      })
      .from(inwardDocuments)
      .leftJoin(documents, eq(documents.id, inwardDocuments.documentId))
      .where(
        and(eq(inwardDocuments.inwardId, inwardId), eq(inwardDocuments.orgId, orgId)),
      )
      .orderBy(asc(inwardDocuments.createdAt)),

  /**
   * Update the documentMatched flag directly (used to auto-resolve receipt mismatch when
   * discrepancy notes are resolved).
   */
  setDocumentMatched: async (
    orgId: string,
    id: string,
    documentMatched: boolean,
  ): Promise<InwardRow | undefined> => {
    const rows = await db.orm
      .update(inwards)
      .set({
        documentMatched,
        updatedAt: new Date(),
      })
      .where(and(eq(inwards.id, id), eq(inwards.orgId, orgId)))
      .returning();
    return rows[0];
  },

  /**
   * The receipt's live document, if it has one.
   *
   * "Live" means not cancelled. Used to decide whether the receipt's own lines may still change: once
   * a document has been issued against them they are its basis, and a voided one frees them again.
   */
  /**
   * The issued document this particular LINE was counted onto, if any.
   *
   * Per line, not per receipt: a receipt can hold several GRNs now, and an issued one covering
   * line 1 says nothing about line 2. Asking at the receipt level froze lines no document had
   * ever cited.
   */
  findIssuedGrnForLine: async (
    orgId: string,
    inwardLineId: string,
  ): Promise<{ grnNumber: string } | undefined> => {
    const rows = await db.orm
      .select({ grnNumber: grns.grnNumber })
      .from(grnLines)
      .innerJoin(grns, eq(grns.id, grnLines.grnId))
      .where(
        and(
          eq(grnLines.orgId, orgId),
          eq(grnLines.inwardLineId, inwardLineId),
          eq(grns.status, 'issued'),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** One receipt the org owns, or undefined. Scoped by org, so a cross-org id reads as absent. */
  findById: async (orgId: string, id: string): Promise<InwardRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(inwards)
      .where(and(eq(inwards.id, id), eq(inwards.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** Category names by code, among those the org can see (shared or its own). */
  findCategoryNames: async (
    orgId: string,
    codes: string[],
  ): Promise<Map<string, string>> => {
    if (codes.length === 0) return new Map();
    const rows = await db.orm
      .select({ code: materialCategories.code, name: materialCategories.name })
      .from(materialCategories)
      .where(
        and(
          inArray(materialCategories.code, [...new Set(codes)]),
          or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId)),
        ),
      );
    return new Map(rows.map((row) => [row.code, row.name]));
  },

  /** A receipt's lines, in the order a person counts them. */
  findLines: async (orgId: string, inwardId: string): Promise<InwardLineWithPart[]> =>
    readLines(db, and(eq(inwardLines.inwardId, inwardId), eq(inwardLines.orgId, orgId))),

  /** Lines of any of the org's receipts, by id, with the same facts as `findLines`. */
  findLinesByIds: async (orgId: string, ids: string[]): Promise<InwardLineWithPart[]> =>
    ids.length === 0
      ? []
      : readLines(
          db,
          and(inArray(inwardLines.id, [...new Set(ids)]), eq(inwardLines.orgId, orgId)),
        ),

  /** One line of a receipt the org owns, or undefined. */
  findLine: async (
    orgId: string,
    inwardId: string,
    lineId: string,
  ): Promise<InwardLineWithPart | undefined> =>
    (
      await readLines(
        db,
        and(
          eq(inwardLines.id, lineId),
          eq(inwardLines.inwardId, inwardId),
          eq(inwardLines.orgId, orgId),
        ),
      )
    )[0],

  /** A receipt's discrepancies, in chronological order. */
  findDiscrepancies: async (
    orgId: string,
    inwardId: string,
  ): Promise<InwardDiscrepancyRow[]> =>
    db.orm
      .select()
      .from(inwardDiscrepancies)
      .where(
        and(
          eq(inwardDiscrepancies.inwardId, inwardId),
          eq(inwardDiscrepancies.orgId, orgId),
        ),
      )
      .orderBy(asc(inwardDiscrepancies.createdAt)),

  /** One discrepancy the org owns, or undefined. */
  findDiscrepancyById: async (
    orgId: string,
    inwardId: string,
    discrepancyId: string,
  ): Promise<InwardDiscrepancyRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(inwardDiscrepancies)
      .where(
        and(
          eq(inwardDiscrepancies.id, discrepancyId),
          eq(inwardDiscrepancies.inwardId, inwardId),
          eq(inwardDiscrepancies.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** Numbers of all open discrepancies on an inward (used by GRN issue guard). */
  /** A warehouse of this org, or undefined — the FK alone would accept another org's building. */
  findWarehouse: async (orgId: string, warehouseId: string) => {
    const [row] = await db.orm
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.id, warehouseId), eq(warehouses.orgId, orgId)))
      .limit(1);
    return row;
  },

  /** Whether any GRN of this receipt has been issued — i.e. its stock may already be posted. */
  hasIssuedGrn: async (orgId: string, inwardId: string): Promise<boolean> => {
    const [row] = await db.orm
      .select({ id: grns.id })
      .from(grns)
      .where(
        and(
          eq(grns.inwardId, inwardId),
          eq(grns.orgId, orgId),
          eq(grns.status, 'issued'),
        ),
      )
      .limit(1);
    return Boolean(row);
  },

  /**
   * The open notes that hold up receiving, by number.
   *
   * Given a line, only the notes that concern IT: those raised against the line, plus those raised
   * against the delivery as a whole (no line - a paper mismatch, a damaged consignment), which
   * hold every line. A damaged box on line 2 says nothing about the reels on line 1, so it must
   * not keep them out of inspection. Without a line, every open note on the receipt.
   */
  findOpenDiscrepancies: async (
    orgId: string,
    inwardId: string,
    inwardLineId?: string,
  ): Promise<string[]> => {
    const rows = await db.orm
      .select({ discrepancyNumber: inwardDiscrepancies.discrepancyNumber })
      .from(inwardDiscrepancies)
      .where(
        and(
          eq(inwardDiscrepancies.inwardId, inwardId),
          eq(inwardDiscrepancies.orgId, orgId),
          eq(inwardDiscrepancies.status, 'open'),
          inwardLineId
            ? or(
                eq(inwardDiscrepancies.inwardLineId, inwardLineId),
                isNull(inwardDiscrepancies.inwardLineId),
              )
            : undefined,
        ),
      );
    return rows.map((r) => r.discrepancyNumber);
  },

  /** Create a discrepancy record under an atomic number allocation. */
  createDiscrepancy: async (
    orgId: string,
    inwardId: string,
    data: {
      inwardLineId?: string | null;
      category: InwardDiscrepancyCategory;
      affectedQty?: number | null;
      remarks?: string | null;
      immediateActionTaken?: string | null;
      createdByMembershipId?: string | null;
    },
  ): Promise<InwardDiscrepancyRow> =>
    db.transaction(async (tx) => {
      const discrepancyNumber = await allocateDiscrepancyNumber(tx, orgId);
      const [row] = await tx.orm
        .insert(inwardDiscrepancies)
        .values({
          orgId,
          inwardId,
          inwardLineId: data.inwardLineId ?? null,
          discrepancyNumber,
          category: data.category,
          status: 'open',
          affectedQty: data.affectedQty ?? null,
          remarks: data.remarks ?? null,
          immediateActionTaken: data.immediateActionTaken ?? null,
          createdByMembershipId: data.createdByMembershipId ?? null,
        })
        .returning();
      return row;
    }),

  /** Update an inward discrepancy (resolve it or change remarks). */
  updateDiscrepancy: async (
    orgId: string,
    inwardId: string,
    discrepancyId: string,
    patch: {
      status?: InwardDiscrepancyStatus;
      remarks?: string | null;
      disposition?: string | null;
      resolutionRemarks?: string | null;
      resolvedByMembershipId?: string | null;
    },
  ): Promise<InwardDiscrepancyRow | undefined> => {
    const setValues: Partial<typeof inwardDiscrepancies.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (patch.remarks !== undefined) {
      setValues.remarks = patch.remarks;
    }
    if (patch.disposition !== undefined) {
      setValues.disposition = patch.disposition;
    }
    if (patch.resolutionRemarks !== undefined) {
      setValues.resolutionRemarks = patch.resolutionRemarks;
    }
    if (patch.status !== undefined) {
      setValues.status = patch.status;
      if (patch.status === 'resolved') {
        setValues.resolvedAt = new Date();
        setValues.resolvedByMembershipId = patch.resolvedByMembershipId ?? null;
      } else if (patch.status === 'open') {
        setValues.resolvedAt = null;
        setValues.resolvedByMembershipId = null;
      }
    }

    const rows = await db.orm
      .update(inwardDiscrepancies)
      .set(setValues)
      .where(
        and(
          eq(inwardDiscrepancies.id, discrepancyId),
          eq(inwardDiscrepancies.inwardId, inwardId),
          eq(inwardDiscrepancies.orgId, orgId),
        ),
      )
      .returning();

    return rows[0];
  },

  /**
   * Append a line, numbered from the end of the existing series.
   *
   * The receipt row is locked FOR UPDATE first, which is what makes `MAX(line_no) + 1` safe: two
   * people adding a line to the same receipt at once would otherwise read the same maximum and
   * collide on `uq_inward_lines_inward_line_no`. The lock serializes them into 4 then 5 instead of
   * one of them getting a 409 to retry.
   *
   * Numbers are never reused. A removed line leaves its number spent, because the sheet a person
   * annotated said "line 3" and re-pointing that at different material is worse than a gap.
   */
  addLine: async (
    orgId: string,
    inwardId: string,
    values: NewInwardLine & { receivedQty?: number | null },
  ): Promise<InwardLineRow> =>
    db.transaction(async (tx) => {
      await tx.orm
        .select({ id: inwards.id })
        .from(inwards)
        .where(and(eq(inwards.id, inwardId), eq(inwards.orgId, orgId)))
        .for('update');

      const [{ next }] = await tx.orm
        .select({ next: sql<number>`coalesce(max(${inwardLines.lineNo}), 0) + 1` })
        .from(inwardLines)
        .where(and(eq(inwardLines.inwardId, inwardId), eq(inwardLines.orgId, orgId)));

      const [row] = await tx.orm
        .insert(inwardLines)
        .values({ ...values, inwardId, orgId, lineNo: next })
        .returning();

      return row;
    }),

  /**
   * Edit one line. Returns undefined if the line is not the org's, so the caller answers 404
   * rather than reporting a successful update of nothing.
   *
   * `updatedAt` is bumped here rather than by a trigger, matching every other writer in this
   * codebase.
   */
  updateLine: async (
    orgId: string,
    inwardId: string,
    lineId: string,
    patch: Partial<
      Pick<
        typeof inwardLines.$inferInsert,
        | 'mpn'
        | 'manufacturer'
        | 'description'
        | 'cpn'
        | 'msl'
        | 'rohsStatus'
        | 'materialKind'
        | 'unit'
        | 'expectedQty'
        | 'remarks'
      >
    >,
  ): Promise<InwardLineRow | undefined> => {
    const rows = await db.orm
      .update(inwardLines)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        and(
          eq(inwardLines.id, lineId),
          eq(inwardLines.inwardId, inwardId),
          eq(inwardLines.orgId, orgId),
        ),
      )
      .returning();
    return rows[0];
  },

  /**
   * Create a manual receipt at `expected` with its expected lines, in ONE transaction — number
   * allocation included, so a failure spends no number and the org's series stays gap-free, and
   * a receipt whose lines failed halfway never exists to be counted against.
   *
   * The three enums are written here rather than passed in: they are what makes this function
   * the manual path, and a caller able to vary them would make the name a lie.
   *
   *  - `source: 'manual'` is also what PERMITS `createdByMembershipId` to be set at all —
   *    `inwards_dispatch_has_no_author` reserves a null author for the dispatch trigger, so
   *    writing 'dispatch' here would make every row this function inserts illegal.
   *  - `kind: 'purchase'` because `free_issue` needs the project link this path does not take
   *    (`inwards_free_issue_has_project`).
   */
  create: async (
    values: NewInward,
    lines: NewInwardLine[],
  ): Promise<{ inward: InwardRow; lines: InwardLineRow[] }> =>
    db.transaction((tx) => insertInward(tx, values, lines)),

  /**
   * Raise a receipt for what is still outstanding on a purchase order, or nothing.
   *
   * `buildLines` is handed, per order item, the quantity already expected on the org's live
   * receipts for this order, and returns the lines to write. Reading those sums and inserting
   * happen under a lock on the order row, so two clicks of "Create Inward" cannot both see the
   * order as unreceived and both expect the full quantity.
   *
   * Returns undefined when `buildLines` returns no lines — the order is already fully expected.
   */
  createForOrder: async (
    values: NewInward & { orderId: string },
    buildLines: (expectedByItem: Map<string, number>) => NewInwardLine[],
  ): Promise<{ inward: InwardRow; lines: InwardLineRow[] } | undefined> =>
    db.transaction(async (tx) => {
      await tx.orm
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.id, values.orderId), eq(orders.orgId, values.orgId)))
        .for('update');

      // A cancelled receipt expects nothing; every other status — waiting at the gate, counting,
      // or completed (short-closed included) — has already claimed its quantity.
      const expected = await tx.orm
        .select({
          orderItemId: inwardLines.orderItemId,
          quantity: sql<number>`coalesce(sum(${inwardLines.expectedQty}), 0)::int`,
        })
        .from(inwardLines)
        .innerJoin(inwards, eq(inwards.id, inwardLines.inwardId))
        .where(
          and(
            eq(inwardLines.orgId, values.orgId),
            eq(inwardLines.orderId, values.orderId),
            isNotNull(inwardLines.orderItemId),
            ne(inwards.status, 'cancelled'),
          ),
        )
        .groupBy(inwardLines.orderItemId);

      const lines = buildLines(
        new Map(expected.map((row) => [row.orderItemId as string, Number(row.quantity)])),
      );
      if (!lines.length) return undefined;

      return insertInward(tx, values, lines);
    }),

  /**
   * The receipt already written for a consignment, if any. `uq_inwards_shipment` makes this at
   * most one row — one receipt per shipment, ever.
   *
   * Deliberately unscoped by org: the caller is the dispatch path, which holds the shipment and
   * not yet a receipt, and the question being asked is "does a row exist for this shipment"
   * rather than "may this org see it". A hit means the work is already done.
   */
  findIdByShipment: async (shipmentId: string): Promise<string | undefined> => {
    const [row] = await db.orm
      .select({ id: inwards.id })
      .from(inwards)
      .where(eq(inwards.shipmentId, shipmentId))
      .limit(1);
    return row?.id;
  },

  /**
   * An organization's current name, for stamping onto a receipt as the sender.
   *
   * Read once at dispatch and STORED, rather than joined on every read: the name then says who
   * sent this consignment at the time it was sent, which is what a receiving document should
   * say — the same reason an order freezes its party snapshot. A later rename leaves history
   * alone instead of rewriting it.
   */
  findOrgName: async (orgId: string): Promise<string | null> => {
    const [row] = await db.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return row?.name ?? null;
  },

  /**
   * Catalogue matches for the given MPNs — the id, and the RoHS status the receipt line carries
   * forward — keyed by the MPN exactly as it was passed in.
   *
   * `components.mpn_key` is the normalized form and carries the unique, so the lookup matches on
   * that while the returned map is keyed on the caller's own string — the caller holds the
   * shipped MPN, not its normalized twin, and should not have to normalize twice to read its
   * own answer back.
   *
   * A missing part is simply absent from the map. Receiving must never block on the catalogue.
   */
  /**
   * The moisture level the VENDOR stated on the offer each order line was bought from, keyed by
   * `order_item_id`.
   *
   * Receiving used to take this from the catalogue alone (see `findComponentsByMpn` below), which
   * was the only option while an offer could not record one. It is the weaker answer: the gate
   * decides whether to bake before a bag is opened, and what matters there is what the seller
   * promised for THEIR stock — an alternate part, or a reel stored dry, can differ from the
   * catalogue's classification of the MPN.
   *
   * Only `component_sourcing` lines have an offer behind them (`ref_type = 'bom_quote_offer'`);
   * every other service's `ref_id` points at a project, so they are simply absent from the map
   * and fall back as before.
   *
   * The NAME, not the code or the id: `inward_lines.msl` is text a person reads on the receipt.
   */
  findQuotedMslByOrderItem: async (
    orderItemIds: string[],
  ): Promise<Map<string, string>> => {
    const ids = [...new Set(orderItemIds)];
    if (ids.length === 0) return new Map();

    const rows = await db.orm
      .select({
        orderItemId: orderItems.id,
        msl: sql<string | null>`${bomQuoteOffers.msl} ->> 'name'`,
      })
      .from(orderItems)
      .innerJoin(bomQuoteOffers, eq(bomQuoteOffers.id, orderItems.refId))
      .where(and(inArray(orderItems.id, ids), eq(orderItems.refType, 'bom_quote_offer')));

    // Only real answers go in the map, so a `.get()` miss and a stated null read the same at the
    // call site — both mean "the seller said nothing", which is what the fallback is for.
    return new Map(
      rows.flatMap((r) => (r.msl ? [[r.orderItemId, r.msl] as [string, string]] : [])),
    );
  },

  findComponentsByMpn: async (mpns: string[]): Promise<Map<string, CatalogueMatch>> => {
    const wanted = new Map(mpns.map((mpn) => [normalizeMpn(mpn), mpn]));
    if (wanted.size === 0) return new Map();

    const rows = await db.orm
      .select({
        id: components.id,
        mpnKey: components.mpnKey,
        rohsStatus: components.rohsStatus,
        // The level's NAME ('MSL 3'), not its code or its id: `inward_lines.msl` is the text a
        // person reads on the receipt, and it has always held that wording.
        //
        // This is now the FALLBACK. `findQuotedMslByOrderItem` above is preferred, because what
        // the seller promised for this consignment beats a classification of the MPN in general.
        msl: globalMslLevels.name,
      })
      .from(components)
      // LEFT, not inner: a component with no classified level is still a catalogue match, and an
      // inner join would silently drop it and lose its RoHS status too.
      .leftJoin(globalMslLevels, eq(globalMslLevels.id, components.mslLevelId))
      .where(inArray(components.mpnKey, [...wanted.keys()]));

    return new Map(
      rows.flatMap((row) => {
        const original = wanted.get(row.mpnKey);
        return original
          ? [
              [original, { id: row.id, rohsStatus: row.rohsStatus, msl: row.msl }] as [
                string,
                CatalogueMatch,
              ],
            ]
          : [];
      }),
    );
  },

  /**
   * The expected receipt for a dispatch: one `inwards` row and its lines, in the CALLER's
   * transaction.
   *
   * No `db.transaction` of its own — unlike `create` above. This runs inside the transaction
   * that is flipping the shipment to `dispatched`, which is the whole point: the dispatch and
   * the receipt it implies commit together or not at all.
   *
   * `source: 'dispatch'` and a null author are what make this row self-describing. Every CHECK
   * on the table keys off that pair: a dispatch receipt must carry a shipment, must name a
   * vendor org, and must have no author.
   */
  createFromDispatch: async (
    values: NewDispatchInward,
    lines: NewDispatchInwardLine[],
  ): Promise<{ inward: InwardRow; lines: InwardLineRow[] }> => {
    const inwardNumber = await allocateInwardNumber(db, values.orgId);

    const [inward] = await db.orm
      .insert(inwards)
      .values({
        ...values,
        inwardNumber,
        inwardNumberKey: inwardNumber.trim().toLowerCase(),
        source: 'dispatch',
        status: 'expected',
        kind: 'purchase',
        // Required null — see `NewDispatchInward`.
        createdByMembershipId: null,
      })
      .returning();

    const created = lines.length
      ? await db.orm
          .insert(inwardLines)
          .values(
            lines.map((line, index) => ({
              ...line,
              inwardId: inward.id,
              orgId: inward.orgId,
              lineNo: index + 1,
            })),
          )
          .returning()
      : [];

    return { inward, lines: created };
  },

  findOrderForInward: async (
    orgId: string,
    orderId: string,
  ): Promise<typeof orders.$inferSelect | undefined> => {
    const rows = await db.orm
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  findOrg: async (orgId: string): Promise<{ id: string; name: string } | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return rows[0];
  },

  findOrderItemsForInward: async (
    orderId: string,
  ): Promise<(typeof orderItems.$inferSelect)[]> => {
    return db.orm
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.createdAt), asc(orderItems.id));
  },

  findByShipmentId: async (
    orgId: string,
    shipmentId: string,
  ): Promise<InwardRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(inwards)
      .where(and(eq(inwards.orgId, orgId), eq(inwards.shipmentId, shipmentId)))
      .limit(1);
    return rows[0];
  },
});

export type InwardRepository = ReturnType<typeof createInwardRepository>;
