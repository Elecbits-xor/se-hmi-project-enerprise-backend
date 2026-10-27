import { and, asc, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { grnLines, grns } from '../../db/schema/grn.js';
import { inwardLines, inwards } from '../../db/schema/inward.js';
import { organizations } from '../../db/schema/identity.js';
import { iqcNumberSequences, iqcTasks } from '../../db/schema/iqc.js';
import { ncrs, type NcrRow, type NewNcrRow } from '../../db/schema/ncr.js';
import { orders } from '../../db/schema/orders.js';
import { projects } from '../../db/schema/projects.js';
import { lots, stockMovements, stockTransactions } from '../../db/schema/stock.js';
import { bins } from '../../db/schema/storage.js';
import { vendorReturnNotes } from '../../db/schema/vendor-returns.js';
import type { ProjectType, QualityState } from '../../shared/constants/constants.js';
import { projectNameOf } from './ncr.return-note.repository.js';
import type { ListEligibleIqcTasksQuery, ListNcrsQuery } from './ncr.schema.js';

export type NcrRowWithIqc = NcrRow & { iqcTaskNumber?: string | null };

/** An NCR as the screens read it: its row, plus the numbers and project it points at. */
export type NcrReadRow = NcrRow & {
  iqcTaskNumber: string | null;
  vendorReturnNoteNumber: string | null;
  projectName: string | null;
  projectType: ProjectType | null;
  projectOrgId: string | null;
};

// Shared by the single read and the list, which both join `iqcTasks`, `vendorReturnNotes` and
// `projects` onto the report.
const ncrReadColumns = {
  ...getTableColumns(ncrs),
  iqcTaskNumber: iqcTasks.taskNumber,
  vendorReturnNoteNumber: vendorReturnNotes.noteNumber,
  projectName: projectNameOf(ncrs.projectId),
  projectType: projects.type,
  projectOrgId: projects.orgId,
};

/** One leg of the posting a disposition made, joined to the names a screen prints. */
export type DispositionPostingRow = {
  transactionNo: string | null;
  reason: string;
  postedAt: Date;
  binCode: string;
  lotCode: string | null;
  qualityState: QualityState;
  quantity: number;
};

// The part an inspection names: its MPN, or for a board (which has none) the board's name.
const LINE_PART = sql<string | null>`CASE WHEN ${inwardLines.materialKind} = 'pcb'
  THEN coalesce(${inwardLines.mpn}, ${inwardLines.description}) ELSE ${inwardLines.mpn} END`;

/*
 * The inspection, flattened across the chain that gives it an identity: task -> GRN line -> GRN
 * -> inward line -> inward. Selected in one shape by both the picker and the single-task lookup
 * so the NCR a person previews in the dropdown is built from exactly the columns the create call
 * reads back.
 */
const iqcTaskForNcrColumns = {
  id: iqcTasks.id,
  taskNumber: iqcTasks.taskNumber,
  status: iqcTasks.status,
  inspectedQty: iqcTasks.inspectedQty,
  failedQty: iqcTasks.failedQty,
  inspectedAt: iqcTasks.inspectedAt,
  mpn: LINE_PART,
  vendorName: inwards.vendorName,
  lotNumber: grnLines.lotNumber,
  grnNumber: grns.grnNumber,
  materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
  defectSummary: iqcTasks.defectSummary,
  parameterResults: iqcTasks.parameterResults,
  // The receipt's own project, else the project of the order it was received against: a
  // receipt off a vendor's consignment carries the order, a manual one may carry only the
  // project, and stock bought for no project has neither.
  projectId: sql<
    string | null
  >`coalesce(${inwards.projectId}, (select ${orders.projectId} from ${orders} where ${orders.id} = ${inwards.orderId}))`,
};

export type IqcTaskForNcr = {
  id: string;
  taskNumber: string;
  status: string;
  inspectedQty: number;
  failedQty: number;
  inspectedAt: Date | null;
  mpn: string | null;
  vendorName: string | null;
  lotNumber: string | null;
  grnNumber: string;
  materialKind: string;
  defectSummary: unknown;
  parameterResults: unknown;
  projectId: string | null;
};

/*
 * "Something failed here." Failed units alone would miss an inspection that recorded a defect
 * without condemning a unit (a parameter out of spec on a sampled lot), which is exactly the case
 * an NCR exists for, so the defect list counts too. `jsonb_typeof` guards the length call against
 * a row whose column was written as something other than an array.
 */
const hasFailures = or(
  sql`${iqcTasks.failedQty} > 0`,
  eq(iqcTasks.status, 'rejected'),
  sql`jsonb_typeof(${iqcTasks.defectSummary}) = 'array' and jsonb_array_length(${iqcTasks.defectSummary}) > 0`,
)!;

/**
 * No open or dispositioned report already running against the inspection. Written as raw
 * `not exists` rather than a builder subquery because the predicate is shared by the count and the
 * page and has no access to the request-scoped client; `orgId` is bound, not interpolated.
 */
const hasNoActiveNcr = (orgId: string) => sql`not exists (
  select 1
  from ${ncrs}
  where ${ncrs.iqcTaskId} = ${iqcTasks.id}
    and ${ncrs.orgId} = ${orgId}
    and ${ncrs.status} <> 'closed'
)`;

/**
 * Non-Conformance Report (NCR) repository.
 *
 * Encapsulates all database operations for the `ncrs` table and related sequences. Reached only
 * through injected DbClient; no SQL or Drizzle queries leak above this layer.
 */
export const createNcrRepository = (db: DbClient) => {
  return {
    /** The org's display name, for the masthead of its printed reports. */
    findOrgName: async (orgId: string): Promise<string | undefined> => {
      const [row] = await db.orm
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, orgId))
        .limit(1);
      return row?.name;
    },

    allocateNcrNumber: async (orgId: string): Promise<string> => {
      const year = new Date().getFullYear();
      const prefix = `NCR-${year}-`;
      const entityType = 'ncr';

      const [row] = await db.orm
        .insert(iqcNumberSequences)
        .values({
          orgId,
          entityType,
          nextValue: 1,
          prefix,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [iqcNumberSequences.orgId, iqcNumberSequences.entityType],
          set: {
            nextValue: sql`${iqcNumberSequences.nextValue} + 1`,
            updatedAt: new Date(),
          },
        })
        .returning({
          value: iqcNumberSequences.nextValue,
          prefix: iqcNumberSequences.prefix,
        });

      return `${row.prefix}${String(row.value).padStart(5, '0')}`;
    },

    findIqcTaskForPrefill: async (
      orgId: string,
      iqcTaskId: string,
    ): Promise<IqcTaskForNcr | null> => {
      const rows = await db.orm
        .select(iqcTaskForNcrColumns)
        .from(iqcTasks)
        .innerJoin(grnLines, eq(iqcTasks.grnLineId, grnLines.id))
        .innerJoin(grns, eq(grnLines.grnId, grns.id))
        .innerJoin(inwardLines, eq(grnLines.inwardLineId, inwardLines.id))
        .innerJoin(inwards, eq(inwardLines.inwardId, inwards.id))
        .where(and(eq(iqcTasks.orgId, orgId), eq(iqcTasks.id, iqcTaskId)))
        .limit(1);

      return rows[0] ?? null;
    },

    /**
     * The inspections an NCR may be raised from: something failed on them, and no report is
     * already running. An inspection whose active NCR was closed comes back, because a lot can
     * fail again on re-inspection and the closed report is history by then.
     */
    listEligibleIqcTasks: async (
      orgId: string,
      query: ListEligibleIqcTasksQuery,
    ): Promise<{ items: IqcTaskForNcr[]; total: number }> => {
      const conditions = [eq(iqcTasks.orgId, orgId), hasFailures, hasNoActiveNcr(orgId)];

      if (query.search) {
        const pattern = `%${query.search.trim()}%`;
        conditions.push(
          or(
            ilike(iqcTasks.taskNumber, pattern),
            ilike(LINE_PART, pattern),
            ilike(inwards.vendorName, pattern),
            ilike(grnLines.lotNumber, pattern),
            ilike(grns.grnNumber, pattern),
          )!,
        );
      }

      const whereClause = and(...conditions);

      const [countRow] = await db.orm
        .select({ count: sql<number>`count(*)::int` })
        .from(iqcTasks)
        .innerJoin(grnLines, eq(iqcTasks.grnLineId, grnLines.id))
        .innerJoin(grns, eq(grnLines.grnId, grns.id))
        .innerJoin(inwardLines, eq(grnLines.inwardLineId, inwardLines.id))
        .innerJoin(inwards, eq(inwardLines.inwardId, inwards.id))
        .where(whereClause);

      const items = await db.orm
        .select(iqcTaskForNcrColumns)
        .from(iqcTasks)
        .innerJoin(grnLines, eq(iqcTasks.grnLineId, grnLines.id))
        .innerJoin(grns, eq(grnLines.grnId, grns.id))
        .innerJoin(inwardLines, eq(grnLines.inwardLineId, inwardLines.id))
        .innerJoin(inwards, eq(inwardLines.inwardId, inwards.id))
        .where(whereClause)
        .orderBy(desc(sql`coalesce(${iqcTasks.inspectedAt}, ${iqcTasks.createdAt})`))
        .limit(query.limit);

      return { items, total: countRow?.count ?? 0 };
    },

    findOpenNcrByIqcTaskId: async (
      orgId: string,
      iqcTaskId: string,
    ): Promise<NcrRow | null> => {
      const rows = await db.orm
        .select()
        .from(ncrs)
        .where(
          and(
            eq(ncrs.orgId, orgId),
            eq(ncrs.iqcTaskId, iqcTaskId),
            or(eq(ncrs.status, 'open'), eq(ncrs.status, 'disposition_approved')),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    createNcr: async (data: NewNcrRow): Promise<NcrRow> => {
      const [row] = await db.orm.insert(ncrs).values(data).returning();
      return row!;
    },

    findNcrById: async (orgId: string, id: string): Promise<NcrReadRow | null> => {
      const rows = await db.orm
        .select(ncrReadColumns)
        .from(ncrs)
        .leftJoin(iqcTasks, eq(ncrs.iqcTaskId, iqcTasks.id))
        .leftJoin(vendorReturnNotes, eq(ncrs.vendorReturnNoteId, vendorReturnNotes.id))
        .leftJoin(projects, eq(ncrs.projectId, projects.id))
        .where(and(eq(ncrs.orgId, orgId), eq(ncrs.id, id)))
        .limit(1);
      return rows[0] ?? null;
    },

    listNcrs: async (
      orgId: string,
      query: ListNcrsQuery,
    ): Promise<{ items: NcrReadRow[]; total: number }> => {
      const conditions = [eq(ncrs.orgId, orgId)];

      if (query.status) {
        conditions.push(eq(ncrs.status, query.status));
      }
      if (query.severity) {
        conditions.push(eq(ncrs.severity, query.severity));
      }
      if (query.materialKind) {
        conditions.push(eq(ncrs.materialKind, query.materialKind));
      }
      if (query.iqcTaskId) {
        conditions.push(eq(ncrs.iqcTaskId, query.iqcTaskId));
      }
      if (query.search) {
        const pattern = `%${query.search.trim()}%`;
        conditions.push(
          or(
            ilike(ncrs.ncrNumber, pattern),
            ilike(ncrs.mpn, pattern),
            ilike(ncrs.vendorName, pattern),
            ilike(ncrs.description, pattern),
            ilike(iqcTasks.taskNumber, pattern),
          )!,
        );
      }

      const whereClause = and(...conditions);

      const [countRow] = await db.orm
        .select({ count: sql<number>`count(*)::int` })
        .from(ncrs)
        .leftJoin(iqcTasks, eq(ncrs.iqcTaskId, iqcTasks.id))
        .where(whereClause);

      const items = await db.orm
        .select(ncrReadColumns)
        .from(ncrs)
        .leftJoin(iqcTasks, eq(ncrs.iqcTaskId, iqcTasks.id))
        .leftJoin(vendorReturnNotes, eq(ncrs.vendorReturnNoteId, vendorReturnNotes.id))
        .leftJoin(projects, eq(ncrs.projectId, projects.id))
        .where(whereClause)
        .orderBy(query.sort === 'asc' ? asc(ncrs.createdAt) : desc(ncrs.createdAt))
        .limit(query.limit)
        .offset(query.offset);

      return { items, total: countRow?.count ?? 0 };
    },

    getNcrSummary: async (orgId: string) => {
      const rows = await db.orm
        .select({
          status: ncrs.status,
          severity: ncrs.severity,
          count: sql<number>`count(*)::int`,
        })
        .from(ncrs)
        .where(eq(ncrs.orgId, orgId))
        .groupBy(ncrs.status, ncrs.severity);

      let all = 0;
      let open = 0;
      let dispositionApproved = 0;
      let closed = 0;
      let major = 0;
      let minor = 0;

      for (const r of rows) {
        const c = Number(r.count);
        all += c;
        if (r.status === 'open') open += c;
        else if (r.status === 'disposition_approved') dispositionApproved += c;
        else if (r.status === 'closed') closed += c;

        if (r.severity === 'major') major += c;
        else if (r.severity === 'minor') minor += c;
      }

      return { all, open, dispositionApproved, closed, major, minor };
    },

    /**
     * What the disposition actually did to the material, read back from the ledger.
     *
     * The NCR page states the outcome from the POSTING rather than from the disposition column,
     * so the screen cannot claim material was scrapped when the transaction that would have
     * scrapped it was never written. One row per leg, oldest first, as the ledger recorded them.
     */
    findDispositionPosting: async (
      orgId: string,
      ncrId: string,
    ): Promise<DispositionPostingRow[]> =>
      db.orm
        .select({
          transactionNo: stockTransactions.transactionNo,
          // kind is the enum the posting was made under; the reason COLUMN is free text.
          reason: stockTransactions.kind,
          postedAt: stockTransactions.postedAt,
          binCode: bins.binCode,
          lotCode: lots.lotCode,
          qualityState: stockMovements.qualityState,
          quantity: stockMovements.quantity,
        })
        .from(stockMovements)
        .innerJoin(
          stockTransactions,
          and(
            eq(stockTransactions.id, stockMovements.transactionId),
            eq(stockTransactions.orgId, stockMovements.orgId),
          ),
        )
        .innerJoin(bins, eq(bins.id, stockMovements.binId))
        .leftJoin(lots, eq(lots.id, stockMovements.lotId))
        .where(
          and(
            eq(stockMovements.orgId, orgId),
            eq(stockTransactions.sourceType, 'ncr'),
            eq(stockTransactions.sourceId, ncrId),
          ),
        )
        .orderBy(asc(stockMovements.createdAt), asc(stockMovements.id)),

    updateNcr: async (
      orgId: string,
      id: string,
      data: Partial<NewNcrRow>,
    ): Promise<NcrRow | null> => {
      const [updated] = await db.orm
        .update(ncrs)
        .set({ ...data, updatedAt: new Date() })
        .where(and(eq(ncrs.orgId, orgId), eq(ncrs.id, id)))
        .returning();
      return updated ?? null;
    },
  };
};

export type NcrRepository = ReturnType<typeof createNcrRepository>;
