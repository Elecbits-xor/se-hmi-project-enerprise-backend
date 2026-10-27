import { and, asc, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { capas, type CapaRow, type NewCapaRow } from '../../db/schema/capa.js';
import { organizations } from '../../db/schema/identity.js';
import { ncrs } from '../../db/schema/ncr.js';
import { iqcNumberSequences } from '../../db/schema/iqc.js';
import type { ListCapasQuery, ListEligibleNcrsQuery } from './capa.schema.js';

export type NcrForCapa = {
  id: string;
  ncrNumber: string;
  materialKind: string;
  mpn: string | null;
  vendorName: string | null;
  severity: string;
  status: string;
  description: string;
  dueDate: string | null;
  createdAt: Date;
  capaCount: number;
};

/**
 * Corrective and Preventive Action (CAPA) repository.
 *
 * Encapsulates all database operations for the `capas` table and sequential numbering.
 * Reached only through injected DbClient; no SQL or Drizzle queries leak above this layer.
 */
export const createCapaRepository = (db: DbClient) => {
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

    allocateCapaNumber: async (orgId: string): Promise<string> => {
      const year = new Date().getFullYear();
      const prefix = `CAPA-${year}-`;
      const entityType = 'capa';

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

    createCapa: async (data: NewCapaRow): Promise<CapaRow> => {
      const [row] = await db.orm.insert(capas).values(data).returning();
      return row!;
    },

    findCapaById: async (
      orgId: string,
      id: string,
    ): Promise<(CapaRow & { ncrNumber?: string | null }) | null> => {
      const rows = await db.orm
        .select({
          ...getTableColumns(capas),
          ncrNumber: ncrs.ncrNumber,
        })
        .from(capas)
        .leftJoin(ncrs, eq(capas.ncrId, ncrs.id))
        .where(and(eq(capas.orgId, orgId), eq(capas.id, id)))
        .limit(1);
      return rows[0] ?? null;
    },

    listCapas: async (
      orgId: string,
      query: ListCapasQuery,
    ): Promise<{ items: (CapaRow & { ncrNumber?: string | null })[]; total: number }> => {
      const conditions = [eq(capas.orgId, orgId)];

      if (query.status) {
        conditions.push(eq(capas.status, query.status));
      }
      if (query.ncrId) {
        conditions.push(eq(capas.ncrId, query.ncrId));
      }
      if (query.search) {
        const pattern = `%${query.search.trim()}%`;
        conditions.push(
          or(
            ilike(capas.capaNumber, pattern),
            ilike(capas.title, pattern),
            ilike(capas.description, pattern),
            ilike(capas.rootCause, pattern),
            ilike(capas.ownerName, pattern),
            ilike(ncrs.ncrNumber, pattern),
          )!,
        );
      }

      const whereClause = and(...conditions);

      const [countRow] = await db.orm
        .select({ count: sql<number>`count(*)::int` })
        .from(capas)
        .leftJoin(ncrs, eq(capas.ncrId, ncrs.id))
        .where(whereClause);

      const items = await db.orm
        .select({
          ...getTableColumns(capas),
          ncrNumber: ncrs.ncrNumber,
        })
        .from(capas)
        .leftJoin(ncrs, eq(capas.ncrId, ncrs.id))
        .where(whereClause)
        .orderBy(query.sort === 'asc' ? asc(capas.createdAt) : desc(capas.createdAt))
        .limit(query.limit)
        .offset(query.offset);

      return { items, total: countRow?.count ?? 0 };
    },

    /**
     * The NCRs a CAPA can be opened against: every report in the org, newest first, each carrying
     * how many CAPAs already answer it. Closed NCRs stay in the list because a corrective action
     * is often opened after the material decision is executed, not before.
     */
    listEligibleNcrs: async (
      orgId: string,
      query: ListEligibleNcrsQuery,
    ): Promise<{ items: NcrForCapa[]; total: number }> => {
      const conditions = [eq(ncrs.orgId, orgId)];

      if (query.search) {
        const pattern = `%${query.search.trim()}%`;
        conditions.push(
          or(
            ilike(ncrs.ncrNumber, pattern),
            ilike(ncrs.mpn, pattern),
            ilike(ncrs.vendorName, pattern),
            ilike(ncrs.description, pattern),
          )!,
        );
      }

      const whereClause = and(...conditions);

      const [countRow] = await db.orm
        .select({ count: sql<number>`count(*)::int` })
        .from(ncrs)
        .where(whereClause);

      /*
       * The CAPA tally comes from a join rather than a correlated subquery in the select list.
       * Written as a subquery, Drizzle emits the inner column references unqualified, and
       * Postgres then resolves a bare `id` against the INNER table - `capas.ncr_id = capas.id`,
       * which is never true, so every row counted zero. Grouping by the NCR's primary key is
       * enough for Postgres to allow the other columns through unaggregated.
       */
      const items = await db.orm
        .select({
          id: ncrs.id,
          ncrNumber: ncrs.ncrNumber,
          materialKind: ncrs.materialKind,
          mpn: ncrs.mpn,
          vendorName: ncrs.vendorName,
          severity: ncrs.severity,
          status: ncrs.status,
          description: ncrs.description,
          dueDate: ncrs.dueDate,
          createdAt: ncrs.createdAt,
          capaCount: sql<number>`count(${capas.id})::int`,
        })
        .from(ncrs)
        .leftJoin(capas, and(eq(capas.ncrId, ncrs.id), eq(capas.orgId, orgId)))
        .where(whereClause)
        .groupBy(ncrs.id)
        .orderBy(desc(ncrs.createdAt))
        .limit(query.limit);

      return { items, total: countRow?.count ?? 0 };
    },

    updateCapa: async (
      orgId: string,
      id: string,
      data: Partial<NewCapaRow>,
    ): Promise<CapaRow | null> => {
      const [updated] = await db.orm
        .update(capas)
        .set({ ...data, updatedAt: new Date() })
        .where(and(eq(capas.orgId, orgId), eq(capas.id, id)))
        .returning();
      return updated ?? null;
    },
  };
};

export type CapaRepository = ReturnType<typeof createCapaRepository>;
