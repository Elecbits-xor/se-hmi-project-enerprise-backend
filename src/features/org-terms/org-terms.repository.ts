import { and, desc, eq, ne } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { orgTerms } from '../../db/schema/index.js';
import type { OrgTermsRow } from '../../db/schema/index.js';
import type { OrgTermsKind, OrgTermsStatus } from '../../shared/constants/constants.js';

/**
 * Terms data access — the only place `org_terms` is queried.
 *
 * Every read and write is scoped by `(org_id, kind)`. The kind comes from the portal the request
 * arrived through, so a customer-portal call can never reach the org's sales terms even with a
 * correct id — which is what makes the id-based pick at PO/PI issue safe.
 */

export type NewOrgTerms = Pick<
  typeof orgTerms.$inferInsert,
  | 'orgId'
  | 'kind'
  | 'title'
  | 'content'
  | 'effectiveDate'
  | 'isDefault'
  | 'createdByMembershipId'
>;

export type OrgTermsEdit = Partial<
  Pick<
    typeof orgTerms.$inferInsert,
    'title' | 'content' | 'effectiveDate' | 'isDefault' | 'status'
  >
>;

export const createOrgTermsRepository = (db: DbClient) => ({
  /**
   * The section's list. Defaults first, then newest — the order someone scanning for "the one we
   * normally use" expects.
   */
  list: async (
    orgId: string,
    kind: OrgTermsKind,
    // `undefined` means every status — what the service passes for `?status=all`.
    status: OrgTermsStatus | undefined,
  ): Promise<OrgTermsRow[]> =>
    db.orm
      .select()
      .from(orgTerms)
      .where(
        and(
          eq(orgTerms.orgId, orgId),
          eq(orgTerms.kind, kind),
          status ? eq(orgTerms.status, status) : undefined,
        ),
      )
      .orderBy(desc(orgTerms.isDefault), desc(orgTerms.createdAt)),

  /**
   * One set by id, scoped to the org AND the kind.
   *
   * The kind is part of the lookup, not checked afterwards: a PO issue that names the org's sales
   * terms finds nothing and 404s, rather than finding a row and needing a second comparison
   * somebody could forget to write.
   */
  findById: async (
    orgId: string,
    kind: OrgTermsKind,
    id: string,
  ): Promise<OrgTermsRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(orgTerms)
      .where(and(eq(orgTerms.id, id), eq(orgTerms.orgId, orgId), eq(orgTerms.kind, kind)))
      .limit(1);
    return rows[0];
  },

  /** Whether this org already has an active set of this kind — decides the first-set default. */
  hasAny: async (orgId: string, kind: OrgTermsKind): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: orgTerms.id })
      .from(orgTerms)
      .where(
        and(
          eq(orgTerms.orgId, orgId),
          eq(orgTerms.kind, kind),
          eq(orgTerms.status, 'active'),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /**
   * Create a set, demoting the previous default in the SAME transaction when this one claims it.
   *
   * Two statements under one transaction rather than an upsert: the unique index is partial
   * (`is_default AND status = 'active'`), so the old row has to be cleared before the new one
   * lands or the insert violates it. This is the shape `billing_profiles.updateBillingProfile`
   * already uses for its own default.
   */
  create: async (values: NewOrgTerms): Promise<OrgTermsRow> =>
    db.transaction(async (tx) => {
      if (values.isDefault) await clearDefault(tx, values.orgId, values.kind);
      const [row] = await tx.orm.insert(orgTerms).values(values).returning();
      return row;
    }),

  /**
   * Update a set — the same call that retires one and that promotes one.
   *
   * Returns undefined when no row matches, so the caller 404s without a prior read.
   */
  update: async (
    orgId: string,
    kind: OrgTermsKind,
    id: string,
    values: OrgTermsEdit,
  ): Promise<OrgTermsRow | undefined> =>
    db.transaction(async (tx) => {
      if (values.isDefault) await clearDefault(tx, orgId, kind, id);

      const [row] = await tx.orm
        .update(orgTerms)
        .set({ ...values, updatedAt: new Date() })
        .where(
          and(eq(orgTerms.id, id), eq(orgTerms.orgId, orgId), eq(orgTerms.kind, kind)),
        )
        .returning();
      return row;
    }),
});

/**
 * Take the default flag off whatever currently holds it for this (org, kind).
 *
 * `exceptId` spares the row being promoted, so promoting the current default is a no-op rather
 * than a clear-then-set that would briefly leave the kind with no default.
 */
const clearDefault = async (
  tx: DbClient,
  orgId: string,
  kind: OrgTermsKind,
  exceptId?: string,
): Promise<void> => {
  await tx.orm
    .update(orgTerms)
    .set({ isDefault: false })
    .where(
      and(
        eq(orgTerms.orgId, orgId),
        eq(orgTerms.kind, kind),
        eq(orgTerms.isDefault, true),
        exceptId ? ne(orgTerms.id, exceptId) : undefined,
      ),
    );
};

export type OrgTermsRepository = ReturnType<typeof createOrgTermsRepository>;
