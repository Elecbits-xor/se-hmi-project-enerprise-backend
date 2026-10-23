import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import type { BomType } from '../../shared/constants/constants.js';
import {
  bomLineItems,
  components,
  materialCategories,
  materials,
  sourcingProjects,
  type MaterialCategoryRow,
} from '../../db/schema/index.js';

/**
 * Data access for the category chosen by hand on a BOM line. Every read is scoped by `org_id`;
 * the catalogue part a line points at is platform-wide and only read.
 */
export const createLineCategoryRepository = (db: DbClient) => ({
  /** The org's line, with its part and what the part's automatic category is worked out from. */
  findLine: async (
    orgId: string,
    lineId: string,
  ): Promise<
    | {
        id: string;
        rawMpn: string | null;
        chosenCategoryId: string | null;
        bomType: BomType;
        component: {
          id: string;
          category: string | null;
          distributorCategoryId: string | null;
        } | null;
      }
    | undefined
  > => {
    const rows = await db.orm
      .select({
        id: bomLineItems.id,
        rawMpn: bomLineItems.rawMpn,
        chosenCategoryId: bomLineItems.materialCategoryId,
        bomType: sourcingProjects.bomType,
        componentId: components.id,
        category: components.category,
        distributorCategoryId: components.distributorCategoryId,
      })
      .from(bomLineItems)
      .leftJoin(components, eq(components.id, bomLineItems.componentId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, bomLineItems.projectId))
      .where(and(eq(bomLineItems.id, lineId), eq(bomLineItems.orgId, orgId)))
      .limit(1);
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      rawMpn: row.rawMpn,
      chosenCategoryId: row.chosenCategoryId,
      // A line outside a sourcing project is read as electrical: its category comes from a part.
      bomType: (row.bomType as BomType | null) ?? 'electrical',
      component: row.componentId
        ? {
            id: row.componentId,
            category: row.category,
            distributorCategoryId: row.distributorCategoryId,
          }
        : null,
    };
  },

  /**
   * The org's inventory part for this line's part: linked to the catalogue part, or carrying the
   * same MPN (how the quotations screen matches it, see `listLines`).
   */
  findOrgMaterial: async (
    orgId: string,
    componentId: string | null,
    rawMpn: string | null,
  ): Promise<{ id: string; materialCode: string } | undefined> => {
    const sameMpn = rawMpn
      ? sql`lower(${materials.specs} ->> 'mpn') = lower(trim(${rawMpn}))`
      : undefined;
    const samePart = componentId ? eq(materials.componentId, componentId) : undefined;
    if (!sameMpn && !samePart) return undefined;
    const rows = await db.orm
      .select({ id: materials.id, materialCode: materials.materialCode })
      .from(materials)
      .where(and(eq(materials.orgId, orgId), or(samePart, sameMpn)))
      .limit(1);
    return rows[0];
  },

  /** A material category this org may use: a shared one or its own. */
  findVisibleCategory: async (
    orgId: string,
    id: string,
  ): Promise<MaterialCategoryRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(materialCategories)
      .where(
        and(
          eq(materialCategories.id, id),
          or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId)),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** Record the choice on the line, replacing an earlier one. */
  setChosenCategory: async (
    orgId: string,
    lineId: string,
    categoryId: string,
    membershipId: string,
  ): Promise<void> => {
    await db.orm
      .update(bomLineItems)
      .set({
        materialCategoryId: categoryId,
        materialCategorySetByMembershipId: membershipId,
        updatedAt: new Date(),
      })
      .where(and(eq(bomLineItems.id, lineId), eq(bomLineItems.orgId, orgId)));
  },
});

export type LineCategoryRepository = ReturnType<typeof createLineCategoryRepository>;
