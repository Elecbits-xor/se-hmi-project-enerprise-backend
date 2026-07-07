import type { ComponentsDb } from '../../db/componentsClient.js';

/** A matched catalog row (only the fields the lookup needs). */
export interface ComponentRow {
  key: string; // lower(mpn) — the join key back to the request
  manufacturer: string | null;
  description: string | null;
}

/**
 * MPN data access against the external components catalog. The only place that
 * feature touches the catalog DB, and only via parameterized SQL.
 */
export const createMpnRepository = (components: ComponentsDb) => ({
  /**
   * Fetch catalog rows for a set of already-lowercased MPNs. `lower(mpn) = ANY(...)`
   * hits the `idx_components_lower_mpn` functional index, so this stays an index
   * lookup across the ~7M-row table rather than a scan.
   */
  findByLowerMpns: async (lowerMpns: string[]): Promise<ComponentRow[]> => {
    if (lowerMpns.length === 0) return [];
    return components.query<ComponentRow>(
      `SELECT lower(mpn) AS key, manufacturer, description
         FROM ${components.table}
        WHERE lower(mpn) = ANY($1::text[])`,
      [lowerMpns],
    );
  },
});

export type MpnRepository = ReturnType<typeof createMpnRepository>;
