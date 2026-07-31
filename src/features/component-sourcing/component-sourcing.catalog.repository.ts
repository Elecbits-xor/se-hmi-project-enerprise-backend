import { and, eq, gt } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { components, supplierOffers } from '../../db/schema/index.js';

/**
 * Catalog data access — the global `components` row and its `supplier_offers`
 * price/stock cache. Both are global (no org_id), written only by enrichment.
 * This is the DB-first layer the worker checks before any API call, and the
 * upsert target it writes confirmed results back into. Any FOUND part is cached
 * here as its full variation set (quantity-agnostic); provider errors and
 * not-founds are never stored (they live only on the frozen quote snapshot).
 */
export type ComponentRow = typeof components.$inferSelect;
export type SupplierOfferRow = typeof supplierOffers.$inferSelect;

export const createCatalogRepository = (db: DbClient) => ({
  /** DB-first resolve: the catalog row for a normalized MPN key, if we have it. */
  findComponentByMpnKey: async (mpnKey: string): Promise<ComponentRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(components)
      .where(eq(components.mpnKey, mpnKey))
      .limit(1);
    return rows[0];
  },

  /**
   * Cache-hit set: the component's offers still within TTL (`expires_at > now()`).
   * Non-empty means reuse without any API call; empty means refetch.
   */
  findFreshOffers: async (componentId: string): Promise<SupplierOfferRow[]> =>
    db.orm
      .select()
      .from(supplierOffers)
      .where(
        and(
          eq(supplierOffers.componentId, componentId),
          gt(supplierOffers.expiresAt, new Date()),
        ),
      ),

  /**
   * Upsert the catalog row keyed on mpn_key. On re-enrichment we overwrite the
   * descriptive fields with the owning provider's latest data; identity (mpn_key)
   * is the conflict target and never changes. Returns the row (for its id).
   */
  upsertComponent: async (
    values: typeof components.$inferInsert,
  ): Promise<ComponentRow> => {
    const [row] = await db.orm
      .insert(components)
      .values(values)
      .onConflictDoUpdate({
        target: components.mpnKey,
        set: {
          manufacturer: values.manufacturer,
          primarySource: values.primarySource,
          description: values.description,
          detailedDescription: values.detailedDescription,
          category: values.category,
          lifecycleStatus: values.lifecycleStatus,
          datasheetUrl: values.datasheetUrl,
          imageUrl: values.imageUrl,
          productUrl: values.productUrl,
          rohsStatus: values.rohsStatus,
          reachStatus: values.reachStatus,
          eccn: values.eccn,
          htsusCode: values.htsusCode,
          hsnCode: values.hsnCode,
          hsnCodeReason: values.hsnCodeReason,
          lastEnrichedAt: values.lastEnrichedAt ?? new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },

  /**
   * Upsert one provider's cached offer, keyed on (component_id, source) — the one
   * cached row per part per provider. A refetch overwrites the variation set and
   * resets the TTL (fetched_at / expires_at). Returns the row.
   */
  upsertOffer: async (
    values: typeof supplierOffers.$inferInsert,
  ): Promise<SupplierOfferRow> => {
    const [row] = await db.orm
      .insert(supplierOffers)
      .values(values)
      .onConflictDoUpdate({
        target: [supplierOffers.componentId, supplierOffers.source],
        set: {
          currency: values.currency,
          leadTimeDays: values.leadTimeDays,
          stock: values.stock,
          variations: values.variations,
          raw: values.raw,
          fetchedAt: values.fetchedAt ?? new Date(),
          expiresAt: values.expiresAt,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },
});

export type CatalogRepository = ReturnType<typeof createCatalogRepository>;
