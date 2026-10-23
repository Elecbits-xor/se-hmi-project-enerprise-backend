import { and, asc, desc, eq, gte, ilike, inArray, lte, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  type GrnLineRow,
  type GrnRow,
  grnLines,
  grnNumberSequences,
  grns,
  materials,
  inwardDiscrepancies,
  inwardLines,
  inwards,
  memberships,
  users,
} from '../../db/schema/index.js';
import type {
  GrnStatus,
  InwardDiscrepancyCategory,
  MaterialKind,
} from '../../shared/constants/constants.js';
import { allocateDiscrepancyNumber } from '../inward/inward.repository.js';

/**
 * GRN data access — the only place this feature touches the DB.
 *
 * Reads `inwards` and `inward_lines` as well as its own tables: creating a document validates against
 * its receipt, and a carton's quantity keeps the receipt line's total in step. That direction of
 * reach is the house pattern here (auth reads relationships, assembly reads rfq), and it is not a
 * module cycle — the inward feature asks the same question of the `grns` TABLE rather than importing
 * this file.
 */

/** A GRN header with the two facts about its receipt that a client would otherwise re-fetch. */
export type GrnWithInward = GrnRow & {
  inwardNumber: string;
  vendorName: string | null;
  // Who cut the document, resolved to a name for the receiving label's "Receiver" field. Null
  // where the member has since been removed, or on a row no person authored.
  createdByName: string | null;
};

/** A package row plus the identity read through its receipt line. */
export type GrnLineWithPart = GrnLineRow & {
  // The category the line's part is, or will be, filed under; filled in by the service.
  category?: { code: string; name: string } | null;
  // The packaging form's NAME, resolved from `packaging_id` so the response keeps exposing a
  // readable string rather than a uuid the client would have to look up.
  packaging: string | null;
  mpn: string | null;
  /** What KIND of material the receipt line declared. A board legitimately has no MPN. */
  materialKind: MaterialKind | null;
  manufacturer: string | null;
  description: string | null;
  cpn?: string | null;
  msl?: string | null;
  rohsStatus?: string | null;
  materialCode?: string | null;
};

/** A list row plus the roll-ups the table renders, computed in SQL. */
export type GrnSummaryRow = GrnWithInward & {
  lineCount: number;
  receivedQtyTotal: number;
};

/** One package to label. */
export type NewGrnLine = {
  inwardLineId: string;
  lotNumber: string | null;
  // The physical form, as a row in the platform's `packagings` master.
  packagingId?: string | null;
  receivedQty: number;
  // The maker's own lot, where the package shows both. See the column comment on `grn_lines`.
  manufacturerLotCode?: string | null;
  // The date code printed on THIS package — two cartons of one part often carry two.
  dateCode?: string | null;
  manufacturerVerified?: boolean;
  physicalConditionVerified?: boolean;
  lotInformationVerified?: boolean;
  // The store's split at labelling time. The request schemas require it and that it add up to
  // `receivedQty`; optional here only because cartons written before that rule carry none.
  acceptedQty?: number | null;
  rejectedQty?: number | null;
  shelfLifeApplicable?: boolean;
  shelfLifeDuration?: number | null;
  shelfLifeUnit?: string | null;
  manufacturingDate?: Date | null;
  expiryDate?: Date | null;
};

/** A mismatch found while counting a carton, filed against the carton's receipt line. */
export type NewGrnNote = {
  category: InwardDiscrepancyCategory;
  remarks: string | null;
};

/**
 * Why a GRN could not be cut. Returned rather than thrown so the service owns the HTTP mapping,
 * and computed INSIDE the locked transaction, which is the only place the arithmetic is safe.
 */
export type GrnRefusal =
  | { reason: 'lines_not_on_inward'; ids: string[] }
  | { reason: 'already_has_grn'; grnNumber: string; status: GrnStatus }
  | { reason: 'lines_already_received'; lineNos: number[]; grnNumbers: string[] };

/** A carton as the duplicate check sees it: which receipt line, and off which lot. */
export type CartonKey = { inwardLineId: string; lotNumber: string | null };

/**
 * Which of these cartons have already been counted on a live GRN.
 *
 * Keyed on (line, LOT) rather than on the line alone. One receipt line legitimately arrives as
 * several packages — 500 as two reels of 250, each with its own lot and expiry — and a printed
 * label names exactly one of them, so a line is not the unit of counting. What must not happen is
 * the SAME package counted twice, which is what a repeated lot on one line means.
 *
 * A carton with NO lot number is never treated as a duplicate: there is nothing to compare, and
 * refusing the second unlabelled box would block a real delivery to guard against a misclick.
 *
 * A cancelled document does not count — cancelling is precisely what frees a receipt to be
 * recorded again, and a line held by a voided GRN would be unreceivable forever.
 *
 * Takes the transaction, not the pool: the answer is only trustworthy inside the same locked
 * transaction that goes on to insert, or two people counting the same carton at once both read
 * "clear" and both write.
 */
const cartonsAlreadyReceived = async (
  tx: DbClient,
  orgId: string,
  cartons: CartonKey[],
): Promise<{ lineNos: number[]; grnNumbers: string[] }> => {
  // Only lotted cartons can duplicate, so the unlotted ones are not worth a query.
  const lotted = cartons.filter((carton) => carton.lotNumber);
  if (lotted.length === 0) return { lineNos: [], grnNumbers: [] };

  const rows = await tx.orm
    .select({
      lineNo: inwardLines.lineNo,
      grnNumber: grns.grnNumber,
      inwardLineId: grnLines.inwardLineId,
      lotNumber: grnLines.lotNumber,
    })
    .from(grnLines)
    .innerJoin(grns, eq(grns.id, grnLines.grnId))
    .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
    .where(
      and(
        eq(grnLines.orgId, orgId),
        inArray(
          grnLines.inwardLineId,
          lotted.map((carton) => carton.inwardLineId),
        ),
        ne(grns.status, 'cancelled'),
      ),
    );

  // Matched in code rather than as an N-way SQL OR: the list is a handful of cartons, and the
  // pair comparison reads as the rule it is.
  const wanted = new Set(
    lotted.map((carton) => `${carton.inwardLineId}::${carton.lotNumber}`),
  );
  const clashes = rows.filter((row) =>
    wanted.has(`${row.inwardLineId}::${row.lotNumber}`),
  );

  return {
    lineNos: [...new Set(clashes.map((row) => row.lineNo))].sort((a, b) => a - b),
    grnNumbers: [...new Set(clashes.map((row) => row.grnNumber))],
  };
};

/** Aliased so the author join cannot collide with any other use of these tables. */
const createdByMember = alias(memberships, 'grn_created_by_member');
const createdByUser = alias(users, 'grn_created_by_user');

const GRN_NUMBER_PAD = 6;

/** Escape LIKE/ILIKE metacharacters so a user's `%`/`_` match literally. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

export type GrnConflict = 'grnNumber';

/** Name a unique violation on the number series. Unreachable in normal operation — the counter
 *  only moves forward and no endpoint accepts a number — but better a named 409 than a 500. */
export const grnConflictOf = (err: unknown): GrnConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;
  return pgError.constraint === 'uq_grns_org_number' ? 'grnNumber' : undefined;
};

/**
 * Allocate the org's next GRN number — atomic, gap-free, concurrency-safe.
 *
 * Same upsert-then-bump as the receipt and internal-part-number counters, and for the same
 * reason it takes the transaction rather than the pool: the number is allocated in the SAME
 * transaction that inserts the document, so a rollback releases it.
 */
const allocateGrnNumber = async (tx: DbClient, orgId: string): Promise<string> => {
  const [row] = await tx.orm
    .insert(grnNumberSequences)
    .values({ orgId, nextValue: 1 })
    .onConflictDoUpdate({
      target: grnNumberSequences.orgId,
      set: { nextValue: sql`${grnNumberSequences.nextValue} + 1`, updatedAt: new Date() },
    })
    .returning({
      value: grnNumberSequences.nextValue,
      prefix: grnNumberSequences.prefix,
    });

  return `${row.prefix}${String(row.value).padStart(GRN_NUMBER_PAD, '0')}`;
};

/**
 * Recompute a receipt line's received total from the cartons recorded against it.
 *
 * The count is DERIVED, not entered separately. A carton is the unit somebody physically opens and
 * counts, so its quantity is the fact; the line's total is arithmetic over those. Keeping it derived
 * removes the whole class of disagreement where a line says 100 and its cartons say 122 — and it is
 * why correcting a carton after opening it needs no second edit anywhere else.
 *
 * Cancelled documents are excluded: a voided GRN's cartons are not evidence of anything.
 *
 * A line with no live carton reads NULL — "not yet received", the same as before its first GRN —
 * rather than 0, which the screen shows as a 100% shortfall. The exception is a line found at the
 * gate, which has no expected quantity: the row must carry one of the two, so it keeps 0.
 */
const syncReceivedQty = async (
  tx: DbClient,
  orgId: string,
  inwardLineIds: string[],
): Promise<void> => {
  if (!inwardLineIds.length) return;

  await tx.orm
    .update(inwardLines)
    .set({
      receivedQty: sql`coalesce((
        select sum(${grnLines.receivedQty})::int
          from ${grnLines}
          join ${grns} on ${grns.id} = ${grnLines.grnId}
         where ${grnLines.inwardLineId} = ${inwardLines.id}
           and ${grns.status} <> 'cancelled'
      ), case when ${inwardLines.expectedQty} is null then 0 end)`,
      updatedAt: new Date(),
    })
    .where(and(eq(inwardLines.orgId, orgId), inArray(inwardLines.id, inwardLineIds)));
};

export const createGrnRepository = (db: DbClient) => ({
  /**
   * Cut a GRN, or refuse with a reason. One transaction, and the receipt is locked first.
   *
   * The lock is what makes the over-labelling check correct rather than decorative. The rule —
   * the packages labelled against a receipt line may not exceed what the gate counted on it —
   * spans rows, so no CHECK constraint can express it. Read the existing sum and insert without
   * a lock and two concurrent GRNs each see 0 already labelled, each pass, and 500 pieces become
   * 1,000 on the shelf. Locking `inwards` (not the lines) serializes every writer for the whole
   * receipt, which is the granularity the invariant is stated at.
   */
  /**
   * Create the receipt's GRN, or refuse with a reason. One transaction, receipt locked first.
   *
   * ONE open document per receipt LINE. The lock is what makes that a rule rather than a hope:
   * two clients pressing create at once would otherwise both find none and both insert.
   *
   * The cartons define the count, so each affected receipt line's `received_qty` is recomputed from
   * them here. Nothing checks the total against `expected_qty` — a delivery may legitimately be
   * short or over, and that variance is the thing the document exists to record.
   */
  create: async (
    orgId: string,
    inwardId: string,
    values: { remarks: string | null; createdByMembershipId: string },
    lines: NewGrnLine[],
    notes: NewGrnNote[] = [],
  ): Promise<{ grn: GrnRow; lines: GrnLineRow[]; noteNumbers: string[] } | GrnRefusal> =>
    db.transaction(async (tx) => {
      await tx.orm
        .select({ id: inwards.id })
        .from(inwards)
        .where(and(eq(inwards.id, inwardId), eq(inwards.orgId, orgId)))
        .for('update');

      /*
       * One OPEN document per receipt LINE.
       *
       * A GRN documents a single line, so a draft covering line 2 must not stop line 1 being
       * counted — that is the whole point of scoping it per line rather than per receipt. What it
       * does stop is a rival draft for the SAME line: the carton belongs on the one already open.
       *
       * Scoped to the line rather than the receipt for the reason the older rule failed: refusing
       * any non-cancelled GRN on the inward made an issued one final for the whole delivery, so a
       * line left short could never be received at all.
       *
       * Double-counting is still impossible either way: `cartonsAlreadyReceived` below refuses a
       * (line, lot) pair already on a live GRN, whatever its status.
       */
      const requestedLineIds = [...new Set(lines.map((line) => line.inwardLineId))];
      const [live] = await tx.orm
        .selectDistinct({ grnNumber: grns.grnNumber, status: grns.status })
        .from(grns)
        .innerJoin(grnLines, eq(grnLines.grnId, grns.id))
        .where(
          and(
            eq(grns.orgId, orgId),
            eq(grns.inwardId, inwardId),
            eq(grns.status, 'draft'),
            inArray(grnLines.inwardLineId, requestedLineIds),
          ),
        )
        .limit(1);

      if (live) {
        return {
          reason: 'already_has_grn',
          grnNumber: live.grnNumber,
          status: live.status,
        } as const;
      }

      const requestedIds = [...new Set(lines.map((line) => line.inwardLineId))];

      // Every carton must name a line of THIS receipt. The composite FK would catch a foreign one,
      // but as a constraint violation naming `grn_lines_inward_line_fk` — useless to a caller who
      // needs to know WHICH id was wrong.
      const receiptLines = await tx.orm
        .select({ id: inwardLines.id })
        .from(inwardLines)
        .where(
          and(
            eq(inwardLines.inwardId, inwardId),
            eq(inwardLines.orgId, orgId),
            inArray(inwardLines.id, requestedIds),
          ),
        );

      const known = new Set(receiptLines.map((row) => row.id));
      const missing = requestedIds.filter((id) => !known.has(id));
      if (missing.length) return { reason: 'lines_not_on_inward', ids: missing } as const;

      // One carton per receipt line. Checked before the counter is touched, so a refusal does not
      // burn a GRN number.
      const received = await cartonsAlreadyReceived(
        tx,
        orgId,
        lines.map((line) => ({
          inwardLineId: line.inwardLineId,
          lotNumber: line.lotNumber,
        })),
      );
      if (received.lineNos.length > 0) {
        return { reason: 'lines_already_received', ...received } as const;
      }

      const grnNumber = await allocateGrnNumber(tx, orgId);

      const [grn] = await tx.orm
        .insert(grns)
        .values({
          orgId,
          inwardId,
          grnNumber,
          // Derived the same way a user-supplied number would be, so the two paths cannot disagree
          // about what the uniqueness is computed from.
          grnNumberKey: grnNumber.trim().toLowerCase(),
          status: 'draft',
          remarks: values.remarks,
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning();

      const created = await tx.orm
        .insert(grnLines)
        .values(
          lines.map((line, index) => ({
            grnId: grn.id,
            orgId,
            inwardId,
            inwardLineId: line.inwardLineId,
            lineNo: index + 1,
            lotNumber: line.lotNumber,
            manufacturerLotCode: line.manufacturerLotCode ?? null,
            dateCode: line.dateCode ?? null,
            manufacturerVerified: line.manufacturerVerified ?? false,
            physicalConditionVerified: line.physicalConditionVerified ?? false,
            lotInformationVerified: line.lotInformationVerified ?? false,
            /*
             * `packagingId`, not `packaging`. The column was renamed when packaging became a
             * master row, and this insert kept the old key — which Drizzle does not reject on the
             * ARRAY form of `.values()`, so every carton created through this path silently
             * stored a null form and every label printed "-" for Package Type.
             */
            packagingId: line.packagingId ?? null,
            receivedQty: line.receivedQty,
            acceptedQty: line.acceptedQty ?? null,
            rejectedQty: line.rejectedQty ?? null,
            shelfLifeApplicable: line.shelfLifeApplicable ?? false,
            shelfLifeDuration: line.shelfLifeDuration ?? null,
            shelfLifeUnit: line.shelfLifeUnit ?? null,
            manufacturingDate: line.manufacturingDate ?? null,
            expiryDate: line.expiryDate ?? null,
            createdByMembershipId: values.createdByMembershipId,
          })),
        )
        .returning();

      await syncReceivedQty(tx, orgId, requestedIds);

      /*
       * The mismatches the clerk flagged on these cartons, filed in the SAME transaction.
       *
       * They used to be raised by the client after the GRN came back, which left a window in which
       * the document existed with nothing holding it. Now that a GRN issues itself unless a note
       * holds it, that window would send a carton known to be wrong into inspection. Written here,
       * the note and the document land together or not at all. A GRN covers one receipt line, so
       * every note is filed against that line.
       */
      const noteNumbers: string[] = [];
      for (const note of notes) {
        const discrepancyNumber = await allocateDiscrepancyNumber(tx, orgId);
        await tx.orm.insert(inwardDiscrepancies).values({
          orgId,
          inwardId,
          inwardLineId: requestedIds[0],
          discrepancyNumber,
          category: note.category,
          status: 'open',
          remarks: note.remarks,
          createdByMembershipId: values.createdByMembershipId,
        });
        noteNumbers.push(discrepancyNumber);
      }

      // Stock is NOT credited here: the document lands as a draft, and `issue` is the one place
      // inventory moves. The service issues it straight after unless a note above holds it.
      return { grn, lines: created, noteNumbers };
    }),

  /**
   * The draft GRNs on a receipt, each with the receipt line it documents. A GRN covers exactly
   * one line, so the line read off any of its cartons is the document's line.
   */
  findDraftsOnInward: async (
    orgId: string,
    inwardId: string,
  ): Promise<{ id: string; grnNumber: string; inwardLineId: string }[]> =>
    db.orm
      .selectDistinct({
        id: grns.id,
        grnNumber: grns.grnNumber,
        inwardLineId: grnLines.inwardLineId,
      })
      .from(grns)
      .innerJoin(grnLines, eq(grnLines.grnId, grns.id))
      .where(
        and(eq(grns.orgId, orgId), eq(grns.inwardId, inwardId), eq(grns.status, 'draft')),
      )
      .orderBy(asc(grns.grnNumber)),

  /** One GRN the org owns, with its receipt's number and vendor. */
  findById: async (orgId: string, id: string): Promise<GrnWithInward | undefined> => {
    const rows = await db.orm
      .select({
        ...getGrnColumns(),
        inwardNumber: inwards.inwardNumber,
        vendorName: inwards.vendorName,
        createdByName: createdByUser.fullName,
      })
      .from(grns)
      .innerJoin(inwards, eq(inwards.id, grns.inwardId))
      // Left, twice: the author is nullable and the membership is ON DELETE SET NULL, so an inner
      // join would drop documents whose author has left the org.
      .leftJoin(createdByMember, eq(createdByMember.id, grns.createdByMembershipId))
      .leftJoin(createdByUser, eq(createdByUser.id, createdByMember.userId))
      .where(and(eq(grns.id, id), eq(grns.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * A document's cartons, each carrying the part identity read through its receipt line.
   *
   * An inner join, not a copy: `grn_lines` deliberately stores no MPN, so this is the only place the
   * two are put together and they cannot disagree.
   */
  findLines: async (orgId: string, grnId: string): Promise<GrnLineWithPart[]> =>
    db.orm
      .select({
        id: grnLines.id,
        grnId: grnLines.grnId,
        orgId: grnLines.orgId,
        inwardId: grnLines.inwardId,
        inwardLineId: grnLines.inwardLineId,
        lineNo: grnLines.lineNo,
        lotNumber: grnLines.lotNumber,
        manufacturerLotCode: grnLines.manufacturerLotCode,
        manufacturerVerified: grnLines.manufacturerVerified,
        physicalConditionVerified: grnLines.physicalConditionVerified,
        lotInformationVerified: grnLines.lotInformationVerified,
        packagingId: grnLines.packagingId,
        // The form's NAME, so the response keeps exposing a readable string now that the column
        // is an id. Aliased inside the subquery, because an unqualified column in a select-list
        // subquery resolves against the OUTER query first.
        packaging: sql<
          string | null
        >`(SELECT p.name FROM global_packagings p WHERE p.id = ${grnLines.packagingId})`,
        /*
         * The package's own date code, falling back to what the GATE read off the consignment.
         *
         * Per-package on purpose — two reels in one delivery legitimately carry different codes —
         * but nothing at the bench captures it yet, so every row would otherwise be null and the
         * receiving label would print a dash for a code the gate had already written down.
         */
        dateCode: sql<
          string | null
        >`coalesce(${grnLines.dateCode}, ${inwardLines.dateCode})`,
        receivedQty: grnLines.receivedQty,
        acceptedQty: grnLines.acceptedQty,
        rejectedQty: grnLines.rejectedQty,
        shelfLifeApplicable: grnLines.shelfLifeApplicable,
        shelfLifeDuration: grnLines.shelfLifeDuration,
        shelfLifeUnit: grnLines.shelfLifeUnit,
        manufacturingDate: grnLines.manufacturingDate,
        expiryDate: grnLines.expiryDate,
        createdByMembershipId: grnLines.createdByMembershipId,
        createdAt: grnLines.createdAt,
        updatedAt: grnLines.updatedAt,
        mpn: inwardLines.mpn,
        materialKind: inwardLines.materialKind,
        manufacturer: inwardLines.manufacturer,
        description: inwardLines.description,
        cpn: inwardLines.cpn,
        msl: inwardLines.msl,
        rohsStatus: inwardLines.rohsStatus,
        materialCode: materials.materialCode,
      })
      .from(grnLines)
      .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
      .leftJoin(
        materials,
        and(
          eq(materials.orgId, grnLines.orgId),
          sql`lower(trim(${inwardLines.mpn})) = lower(${materials.specs}->>'mpn')`,
        ),
      )
      .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)))
      .orderBy(asc(grnLines.lineNo)),

  /** One carton row, scoped by org and document. */
  findLine: async (
    orgId: string,
    grnId: string,
    lineId: string,
  ): Promise<GrnLineRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(grnLines)
      .where(
        and(
          eq(grnLines.id, lineId),
          eq(grnLines.grnId, grnId),
          eq(grnLines.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Edit one carton of a DRAFT document: its lot, its quantity, its verdict.
   *
   * Draft-only, enforced in the WHERE rather than checked first, so the guard cannot be raced past
   * by an issue landing between the read and the write. Undefined means the carton is absent, of
   * another org, or on a document that is no longer a draft — the service re-reads to say which.
   *
   * Changing a quantity recomputes the receipt line's total in the same transaction: the carton is
   * the fact, the line total is arithmetic over the cartons.
   */
  updateLine: async (
    orgId: string,
    grnId: string,
    lineId: string,
    patch: {
      lotNumber?: string | null;
      dateCode?: string | null;
      manufacturerLotCode?: string | null;
      manufacturerVerified?: boolean;
      physicalConditionVerified?: boolean;
      lotInformationVerified?: boolean;
      // The physical form, as a row in the platform's `packagings` master.
      packagingId?: string | null;
      receivedQty?: number;
      acceptedQty?: number | null;
      rejectedQty?: number | null;
      shelfLifeApplicable?: boolean;
      shelfLifeDuration?: number | null;
      shelfLifeUnit?: string | null;
      manufacturingDate?: Date | null;
      expiryDate?: Date | null;
    },
  ): Promise<GrnLineRow | undefined> =>
    db.transaction(async (tx) => {
      const [draft] = await tx.orm
        .select({ id: grns.id })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .for('update');

      if (!draft) return undefined;

      const [row] = await tx.orm
        .update(grnLines)
        .set({ ...patch, updatedAt: new Date() })
        .where(
          and(
            eq(grnLines.id, lineId),
            eq(grnLines.grnId, grnId),
            eq(grnLines.orgId, orgId),
          ),
        )
        .returning();

      if (!row) return undefined;
      if (patch.receivedQty !== undefined) {
        await syncReceivedQty(tx, orgId, [row.inwardLineId]);
      }
      return row;
    }),

  /** Append a carton to a draft. Numbered from the end of the document's series. */
  addLine: async (
    orgId: string,
    grnId: string,
    values: NewGrnLine & { createdByMembershipId: string },
  ): Promise<
    | GrnLineRow
    | undefined
    | { reason: 'line_not_on_inward' }
    | { reason: 'line_not_on_grn' }
    | { reason: 'lines_already_received'; lineNos: number[]; grnNumbers: string[] }
  > =>
    db.transaction(async (tx) => {
      const [draft] = await tx.orm
        .select({ id: grns.id, inwardId: grns.inwardId })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .for('update');

      if (!draft) return undefined;

      const [receiptLine] = await tx.orm
        .select({ id: inwardLines.id })
        .from(inwardLines)
        .where(
          and(
            eq(inwardLines.id, values.inwardLineId),
            eq(inwardLines.inwardId, draft.inwardId),
            eq(inwardLines.orgId, orgId),
          ),
        )
        .limit(1);

      if (!receiptLine) return { reason: 'line_not_on_inward' } as const;

      /*
       * The carton has to belong to the line this document is for. A GRN covers one receipt line,
       * so a carton of a different part is a different document — without this the create rule
       * would hold and the add-carton route would quietly undo it.
       */
      const [otherLine] = await tx.orm
        .select({ inwardLineId: grnLines.inwardLineId })
        .from(grnLines)
        .where(
          and(
            eq(grnLines.grnId, grnId),
            eq(grnLines.orgId, orgId),
            ne(grnLines.inwardLineId, values.inwardLineId),
          ),
        )
        .limit(1);

      if (otherLine) return { reason: 'line_not_on_grn' } as const;

      const received = await cartonsAlreadyReceived(tx, orgId, [
        { inwardLineId: values.inwardLineId, lotNumber: values.lotNumber },
      ]);
      if (received.lineNos.length > 0) {
        return { reason: 'lines_already_received', ...received } as const;
      }

      const [{ next }] = await tx.orm
        .select({ next: sql<number>`coalesce(max(${grnLines.lineNo}), 0) + 1` })
        .from(grnLines)
        .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)));

      const [row] = await tx.orm
        .insert(grnLines)
        .values({
          grnId,
          orgId,
          inwardId: draft.inwardId,
          inwardLineId: values.inwardLineId,
          lineNo: next,
          lotNumber: values.lotNumber,
          manufacturerLotCode: values.manufacturerLotCode ?? null,
          dateCode: values.dateCode ?? null,
          // The bench checks and the split, as the create path stores them. Leaving them out made
          // every carton after the first arrive with no checks and no split, so IQC inspected the
          // whole count however much the store had already rejected.
          manufacturerVerified: values.manufacturerVerified ?? false,
          physicalConditionVerified: values.physicalConditionVerified ?? false,
          lotInformationVerified: values.lotInformationVerified ?? false,
          packagingId: values.packagingId ?? null,
          receivedQty: values.receivedQty,
          acceptedQty: values.acceptedQty ?? null,
          rejectedQty: values.rejectedQty ?? null,
          shelfLifeApplicable: values.shelfLifeApplicable ?? false,
          shelfLifeDuration: values.shelfLifeDuration ?? null,
          shelfLifeUnit: values.shelfLifeUnit ?? null,
          manufacturingDate: values.manufacturingDate ?? null,
          expiryDate: values.expiryDate ?? null,
          createdByMembershipId: values.createdByMembershipId,
        })
        .returning();

      await syncReceivedQty(tx, orgId, [values.inwardLineId]);
      return row;
    }),

  /**
   * Remove a carton from a draft.
   *
   * Its number is not reused — the remaining cartons keep theirs, so a gap appears. That is
   * deliberate: renumbering would change what "carton 3" refers to on anything already written down.
   */
  deleteLine: async (
    orgId: string,
    grnId: string,
    lineId: string,
  ): Promise<{ removed: true; remaining: number } | undefined> =>
    db.transaction(async (tx) => {
      const [draft] = await tx.orm
        .select({ id: grns.id })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
        .for('update');

      if (!draft) return undefined;

      const [row] = await tx.orm
        .delete(grnLines)
        .where(
          and(
            eq(grnLines.id, lineId),
            eq(grnLines.grnId, grnId),
            eq(grnLines.orgId, orgId),
          ),
        )
        .returning({ inwardLineId: grnLines.inwardLineId });

      if (!row) return undefined;
      await syncReceivedQty(tx, orgId, [row.inwardLineId]);

      const [{ remaining }] = await tx.orm
        .select({ remaining: sql<number>`count(*)::int` })
        .from(grnLines)
        .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)));

      return { removed: true, remaining };
    }),

  /**
   * Void a document, reversing whatever it credited.
   *
   * Works from `draft` (nothing to reverse) and from `issued` (its stock comes back out). The status
   * is in the WHERE, so exactly one caller can perform the transition — which is what stops a
   * double reversal.
   *
   * The reversal is read from the events the issue wrote, not recomputed from the cartons: it can
   * then only ever undo what was actually credited, even if a carton was edited in between.
   */
  /**
   * Mark the document cancelled and name the lines whose postings must be reversed.
   *
   * DB WRITES ONLY. Reversing the stock is the stock service's job, and the GRN service calls it
   * inside the same transaction — a repository reaching for a service would invert the layering.
   *
   * `txClient` is required, not defaulted: the status change and the reversal have to land
   * together, or a cancelled GRN would leave its material credited.
   */
  cancel: async (
    orgId: string,
    id: string,
    reason: string,
    txClient: DbClient,
  ): Promise<{ grn: GrnRow; lineIds: string[] } | undefined> => {
    const [grn] = await txClient.orm
      .update(grns)
      .set({ status: 'cancelled', cancellationReason: reason, updatedAt: new Date() })
      .where(and(eq(grns.id, id), eq(grns.orgId, orgId), ne(grns.status, 'cancelled')))
      .returning();

    if (!grn) return undefined;

    const lines = await txClient.orm
      .select({ id: grnLines.id, inwardLineId: grnLines.inwardLineId })
      .from(grnLines)
      .where(and(eq(grnLines.grnId, grn.id), eq(grnLines.orgId, orgId)));

    // The cancelled cartons stop counting as received. Every other GRN write re-derives this, and
    // cancel did not — so a cancelled line still read as fully received, and the screen hid its
    // Create GRN because there was "nothing left" to count.
    await syncReceivedQty(txClient, orgId, [
      ...new Set(lines.map((l) => l.inwardLineId)),
    ]);

    return { grn, lineIds: lines.map((l) => l.id) };
  },

  /** One page of the org's GRNs, with the count matching the same filters. */
  list: async (
    orgId: string,
    opts: {
      q?: string;
      status?: GrnStatus;
      inwardId?: string;
      createdFrom?: Date;
      createdTo?: Date;
      sort: 'asc' | 'desc';
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: GrnSummaryRow[]; total: number }> => {
    const dir = opts.sort === 'asc' ? asc : desc;

    // Builder-built rather than raw `sql` templates: inside a template drizzle renders a Column
    // without its table qualifier, and an unqualified `"id"` inside the subquery resolves to
    // `grn_lines.id` instead of the outer GRN — a correlation that is never true, so every count
    // silently returns 0. See the same note in inward.repository.ts.
    const lineCount = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`count(*)::int` })
      .from(grnLines)
      .where(eq(grnLines.grnId, grns.id))}, 0)`;
    const receivedQtyTotal = sql<number>`coalesce(${db.orm
      .select({ value: sql<number>`sum(${grnLines.receivedQty})::int` })
      .from(grnLines)
      .where(eq(grnLines.grnId, grns.id))}, 0)`;

    const scope = and(
      eq(grns.orgId, orgId),
      opts.q ? ilike(grns.grnNumber, likePattern(opts.q)) : undefined,
      opts.status ? eq(grns.status, opts.status) : undefined,
      opts.inwardId ? eq(grns.inwardId, opts.inwardId) : undefined,
      opts.createdFrom ? gte(grns.createdAt, opts.createdFrom) : undefined,
      opts.createdTo ? lte(grns.createdAt, opts.createdTo) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          ...getGrnColumns(),
          inwardNumber: inwards.inwardNumber,
          vendorName: inwards.vendorName,
          createdByName: createdByUser.fullName,
          lineCount,
          receivedQtyTotal,
        })
        .from(grns)
        .innerJoin(inwards, eq(inwards.id, grns.inwardId))
        .leftJoin(createdByMember, eq(createdByMember.id, grns.createdByMembershipId))
        .leftJoin(createdByUser, eq(createdByUser.id, createdByMember.userId))
        .where(scope)
        // `id` as the tiebreaker: created_at can tie, and with offset paging a non-unique sort
        // key can skip or duplicate rows across pages.
        .orderBy(dir(grns.createdAt), dir(grns.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(grns)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * Move a draft to `issued`.
   *
   * The status is part of the WHERE, not read and then written. That makes the transition atomic:
   * exactly one caller can move the row out of `draft`, so exactly one caller goes on to post the
   * receipt to stock. A second attempt updates nothing and returns undefined.
   *
   * Stock is NOT posted here: the receipt needs the part, the lot and the warehouse's receiving
   * bin resolved, which is the service's job (see `grn.service` issue).
   */
  issue: async (orgId: string, id: string): Promise<GrnRow | undefined> => {
    const [grn] = await db.orm
      .update(grns)
      .set({ status: 'issued', updatedAt: new Date() })
      .where(and(eq(grns.id, id), eq(grns.orgId, orgId), eq(grns.status, 'draft')))
      .returning();
    return grn;
  },
});

/** The header columns, listed once so the detail and list selects cannot drift apart. */
const getGrnColumns = () => ({
  id: grns.id,
  orgId: grns.orgId,
  inwardId: grns.inwardId,
  grnNumber: grns.grnNumber,
  grnNumberKey: grns.grnNumberKey,
  status: grns.status,
  remarks: grns.remarks,
  cancellationReason: grns.cancellationReason,
  createdByMembershipId: grns.createdByMembershipId,
  createdAt: grns.createdAt,
  updatedAt: grns.updatedAt,
});

export type GrnRepository = ReturnType<typeof createGrnRepository>;
