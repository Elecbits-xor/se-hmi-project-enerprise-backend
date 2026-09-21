import { and, desc, eq, getTableColumns, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { capas, type CapaRow, type NewCapaRow } from '../../db/schema/capa.js';
import { ncrs } from '../../db/schema/ncr.js';
import { iqcNumberSequences } from '../../db/schema/iqc.js';
import type { ListCapasQuery } from './capa.schema.js';

/**
 * Corrective and Preventive Action (CAPA) repository.
 *
 * Encapsulates all database operations for the `capas` table and sequential numbering.
 * Reached only through injected DbClient; no SQL or Drizzle queries leak above this layer.
 */
export const createCapaRepository = (db: DbClient) => {
  return {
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
        .orderBy(desc(capas.createdAt))
        .limit(query.limit)
        .offset(query.offset);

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
