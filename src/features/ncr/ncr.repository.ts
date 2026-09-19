import { and, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { grnLines, grns } from '../../db/schema/grn.js';
import { inwardLines, inwards } from '../../db/schema/inward.js';
import { iqcNumberSequences, iqcTasks } from '../../db/schema/iqc.js';
import { ncrs, type NcrRow, type NewNcrRow } from '../../db/schema/ncr.js';
import type { ListNcrsQuery } from './ncr.schema.js';

export type NcrRowWithIqc = NcrRow & { iqcTaskNumber?: string | null };

/**
 * Non-Conformance Report (NCR) repository.
 *
 * Encapsulates all database operations for the `ncrs` table and related sequences. Reached only
 * through injected DbClient; no SQL or Drizzle queries leak above this layer.
 */
export const createNcrRepository = (db: DbClient) => {
  return {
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

    findIqcTaskForPrefill: async (orgId: string, iqcTaskId: string) => {
      const rows = await db.orm
        .select({
          id: iqcTasks.id,
          taskNumber: iqcTasks.taskNumber,
          mpn: sql<string>`coalesce(${inwardLines.mpn}, '')`,
          vendorName: inwards.vendorName,
          lotNumber: grnLines.lotNumber,
          materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
          defectSummary: iqcTasks.defectSummary,
          parameterResults: iqcTasks.parameterResults,
        })
        .from(iqcTasks)
        .innerJoin(grnLines, eq(iqcTasks.grnLineId, grnLines.id))
        .innerJoin(grns, eq(grnLines.grnId, grns.id))
        .innerJoin(inwardLines, eq(grnLines.inwardLineId, inwardLines.id))
        .innerJoin(inwards, eq(inwardLines.inwardId, inwards.id))
        .where(and(eq(iqcTasks.orgId, orgId), eq(iqcTasks.id, iqcTaskId)))
        .limit(1);

      return rows[0] ?? null;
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

    findNcrById: async (
      orgId: string,
      id: string,
    ): Promise<(NcrRow & { iqcTaskNumber: string | null }) | null> => {
      const rows = await db.orm
        .select({
          ...getTableColumns(ncrs),
          iqcTaskNumber: iqcTasks.taskNumber,
        })
        .from(ncrs)
        .leftJoin(iqcTasks, eq(ncrs.iqcTaskId, iqcTasks.id))
        .where(and(eq(ncrs.orgId, orgId), eq(ncrs.id, id)))
        .limit(1);
      return rows[0] ?? null;
    },

    listNcrs: async (
      orgId: string,
      query: ListNcrsQuery,
    ): Promise<{
      items: (NcrRow & { iqcTaskNumber: string | null })[];
      total: number;
    }> => {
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
        .select({
          ...getTableColumns(ncrs),
          iqcTaskNumber: iqcTasks.taskNumber,
        })
        .from(ncrs)
        .leftJoin(iqcTasks, eq(ncrs.iqcTaskId, iqcTasks.id))
        .where(whereClause)
        .orderBy(desc(ncrs.createdAt))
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
