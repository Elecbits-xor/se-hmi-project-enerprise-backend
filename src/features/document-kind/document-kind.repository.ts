import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import { globalDocumentKinds } from '../../db/schema/index.js';
import type { GlobalDocumentKindRow } from '../../db/schema/index.js';
import type { DocumentKindStatus } from '../../shared/constants/constants.js';

/**
 * Document kind data access — the only place this feature touches `global_document_kinds`. The
 * list is platform-wide, so nothing here is scoped by org: who may read and who may write is
 * decided by the route a call arrives through (neutral read, platform write).
 */

/** What the service supplies to create a kind. `status` is absent by TYPE — a kind cannot be
 *  created already withdrawn. */
export type NewDocumentKind = Omit<
  typeof globalDocumentKinds.$inferInsert,
  'id' | 'createdAt' | 'updatedAt' | 'status'
>;

/** The only fields an edit may touch. `code` and `name` are absent by type: files are filtered by
 *  the code, and the code is derived from the name. */
export type DocumentKindEdit = Partial<
  Pick<typeof globalDocumentKinds.$inferInsert, 'description' | 'status'>
>;

/** Which of the list's uniqueness rules a write collided on. */
export type DocumentKindConflict = 'code' | 'name';

/**
 * Name WHICH identity a unique violation collided on, or undefined for any other error. The code
 * is derived from the name, so both fire on the same mistake — adding a kind that already exists.
 */
export const documentKindConflictOf = (
  err: unknown,
): DocumentKindConflict | undefined => {
  const pgError = pgErrorOf(err);
  if (pgError?.code !== UNIQUE_VIOLATION) return undefined;

  switch (pgError.constraint) {
    case 'uq_global_document_kinds_code':
      return 'code';
    case 'uq_global_document_kinds_name_lower':
      return 'name';
    default:
      return undefined;
  }
};

/** LIKE metacharacters in a typed term are literal: `50%` means fifty percent, not a wildcard. */
const escapeLike = (term: string): string => term.replace(/[\\%_]/g, (c) => `\\${c}`);

export const createDocumentKindRepository = (db: DbClient) => ({
  /** One kind by its id — what an upload names the kind it labels a file with. */
  findById: async (id: string): Promise<GlobalDocumentKindRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalDocumentKinds)
      .where(eq(globalDocumentKinds.id, id))
      .limit(1);
    return rows[0];
  },

  /** One kind by its code — what the platform writes address, and the server's own picks. */
  findByCode: async (code: string): Promise<GlobalDocumentKindRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(globalDocumentKinds)
      .where(eq(globalDocumentKinds.code, code))
      .limit(1);
    return rows[0];
  },

  list: async (opts: {
    status?: DocumentKindStatus;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: GlobalDocumentKindRow[]; total: number }> => {
    const term = opts.search ? `%${escapeLike(opts.search)}%` : undefined;
    const scope = and(
      opts.status ? eq(globalDocumentKinds.status, opts.status) : undefined,
      term
        ? or(ilike(globalDocumentKinds.name, term), ilike(globalDocumentKinds.code, term))
        : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select()
        .from(globalDocumentKinds)
        .where(scope)
        // By name: a picker a person scans for a word, not an order anything is filed in.
        .orderBy(asc(globalDocumentKinds.name))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(globalDocumentKinds)
        .where(scope),
    ]);

    return { rows, total };
  },

  create: async (values: NewDocumentKind): Promise<GlobalDocumentKindRow> => {
    const [row] = await db.orm.insert(globalDocumentKinds).values(values).returning();
    return row;
  },

  /** Update a kind. Returns undefined when no kind has that code, so the caller can 404 without
   *  a prior read. */
  update: async (
    code: string,
    values: DocumentKindEdit,
  ): Promise<GlobalDocumentKindRow | undefined> => {
    const [row] = await db.orm
      .update(globalDocumentKinds)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(globalDocumentKinds.code, code))
      .returning();
    return row;
  },
});

export type DocumentKindRepository = ReturnType<typeof createDocumentKindRepository>;
