import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  components,
  globalUoms,
  materialCategories,
  materials,
  sourcingProjects,
} from '../../db/schema/index.js';
import type { BomType, MaterialItemType } from '../../shared/constants/constants.js';
import { allocateInternalPartNumber } from '../inventory/inventory.repository.js';

/** A project line as the minting decision needs to see it. */
export interface MintableLine {
  lineId: string;
  position: number;
  rawMpn: string | null;
  itemName: string | null;
  manufacturerHint: string | null;
  componentId: string | null;
  /** The catalogue's own category TEXT, for the keyword fallback when nobody chose one. */
  catalogueCategory: string | null;
  distributorCategoryId: string | null;
  /** The category chosen on this line, if any — code and the shelf it files under. */
  chosenCategoryCode: string | null;
  chosenCategoryItemType: MaterialItemType | null;
  /** The org's existing part for this line, matched the way the quotations screen matches. */
  existingMaterialCode: string | null;
}

export const createMaterialCodeRepository = (db: DbClient) => ({
  /** The project, so the caller can read its BOM type and prove it is this org's. */
  findProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string; bomType: BomType } | undefined> => {
    const rows = await db.orm
      .select({ id: sourcingProjects.id, bomType: sourcingProjects.bomType })
      .from(sourcingProjects)
      .where(and(eq(sourcingProjects.id, projectId), eq(sourcingProjects.orgId, orgId)))
      .limit(1);
    return rows[0] as { id: string; bomType: BomType } | undefined;
  },

  /**
   * Every line of the project, with whatever the org already has for it.
   *
   * The LEFT JOIN to `materials` is the one the quotations screen uses, and for the same reason:
   * matched on the MPN the buyer typed rather than on `component_id`, because most material rows
   * were created by hand with no catalogue link and matching on the link misses them. Shaped to
   * hit `uq_materials_org_spec_mpn`, which is what makes it safe to put in a list query — unique
   * means it cannot multiply rows.
   *
   * `lower(trim(...))` on the LINE side only, matching the index expression exactly; trimming the
   * stored side too would turn this into a sequential scan.
   */
  listLines: async (orgId: string, projectId: string): Promise<MintableLine[]> => {
    const rows = await db.orm
      .select({
        lineId: bomLineItems.id,
        position: bomLineItems.position,
        rawMpn: bomLineItems.rawMpn,
        itemName: bomLineItems.itemName,
        manufacturerHint: bomLineItems.manufacturerHint,
        componentId: bomLineItems.componentId,
        catalogueCategory: components.category,
        distributorCategoryId: components.distributorCategoryId,
        chosenCategoryCode: materialCategories.code,
        chosenCategoryItemType: materialCategories.itemType,
        existingMaterialCode: materials.materialCode,
      })
      .from(bomLineItems)
      .leftJoin(components, eq(components.id, bomLineItems.componentId))
      .leftJoin(
        materialCategories,
        eq(materialCategories.id, bomLineItems.materialCategoryId),
      )
      .leftJoin(
        materials,
        and(
          eq(materials.orgId, bomLineItems.orgId),
          isNotNull(bomLineItems.rawMpn),
          sql`lower(${materials.specs} ->> 'mpn') = lower(trim(${bomLineItems.rawMpn}))`,
        ),
      )
      .where(and(eq(bomLineItems.projectId, projectId), eq(bomLineItems.orgId, orgId)))
      .orderBy(asc(bomLineItems.position), asc(bomLineItems.id));
    return rows as MintableLine[];
  },

  /** The base unit every minted part is measured in until somebody corrects it. */
  findPiecesUomId: async (): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: globalUoms.id })
      .from(globalUoms)
      .where(eq(globalUoms.code, 'uom-pieces'))
      .limit(1);
    return rows[0]?.id;
  },

  /**
   * Mint one part and its code, in ONE transaction with the number it is given.
   *
   * `allocateInternalPartNumber` takes the transaction for exactly this reason: a rolled-back
   * insert releases its number instead of leaving a hole in the org's series.
   *
   * `ON CONFLICT DO NOTHING` against `uq_materials_org_spec_mpn` makes a second click a no-op
   * rather than a second code for one part — the guarantee the index widening is what buys, and
   * the reason this returns the code or null rather than throwing.
   */
  mint: async (input: {
    orgId: string;
    itemType: MaterialItemType;
    family: string | undefined;
    mpn: string;
    name: string;
    manufacturer: string | null;
    componentId: string | null;
    baseUomId: string;
    membershipId: string;
  }): Promise<string | null> =>
    db.transaction(async (tx) => {
      const materialCode = await allocateInternalPartNumber(
        tx,
        input.orgId,
        input.itemType,
        input.family,
      );
      const rows = await tx.orm
        .insert(materials)
        .values({
          orgId: input.orgId,
          componentId: input.componentId,
          itemType: input.itemType,
          baseUomId: input.baseUomId,
          name: input.name,
          manufacturer: input.manufacturer,
          specs:
            input.itemType === 'component'
              ? { mpn: input.mpn, category: input.family }
              : { mpn: input.mpn },
          materialCode,
          materialCodeKey: materialCode.trim().toLowerCase(),
          createdByMembershipId: input.membershipId,
        })
        .onConflictDoNothing()
        .returning({ materialCode: materials.materialCode });
      return rows[0]?.materialCode ?? null;
    }),
});

export type MaterialCodeRepository = ReturnType<typeof createMaterialCodeRepository>;
