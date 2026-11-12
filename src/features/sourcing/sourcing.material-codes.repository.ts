import { and, asc, eq, isNotNull, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  components,
  globalUoms,
  materialCategories,
  materials,
  sourcingProjects,
} from '../../db/schema/index.js';
import {
  MATERIAL_CODE_FAMILIES,
  type BomType,
  type MaterialItemType,
} from '../../shared/constants/constants.js';
import { allocateMaterialCodeBlock } from '../org-codes/org-code.repository.js';
import { formatMaterialCode } from '../org-codes/material-code.js';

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
  /** The org's existing part for this line, matched on its MPN or its catalogue part. */
  existingMaterialCode: string | null;
  /**
   * What that part is filed as, carried so the minting decision can defer to it rather than
   * re-deriving a shelf the org has already chosen. Raw, for `materialCategoryCodeOf`.
   */
  existingMaterialSpecs: unknown;
  existingMaterialItemType: MaterialItemType | null;
}

/**
 * The family segment a code prints: a component's material category, every other kind its own
 * type. The same rule `allocateInternalPartNumber` applies one part at a time, stated here
 * because the block allocator hands back numbers and leaves the formatting to the caller.
 */
const familyFor = (itemType: MaterialItemType, family: string | undefined): string =>
  itemType === 'component' ? (family ?? 'Oth') : MATERIAL_CODE_FAMILIES[itemType];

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
        existingMaterialSpecs: materials.specs,
        existingMaterialItemType: materials.itemType,
      })
      .from(bomLineItems)
      .leftJoin(components, eq(components.id, bomLineItems.componentId))
      .leftJoin(
        materialCategories,
        eq(materialCategories.id, bomLineItems.materialCategoryId),
      )
      /*
       * Matched on the MPN **or** the catalogue part, the same pair `findOrgMaterial` uses on
       * the category write path. MPN alone is not enough: a part the org already carries under
       * a differently-spelled MPN would miss, and the line would be minted a second code for
       * the same thing. The catalogue link catches exactly that case, since both rows point at
       * the same component.
       *
       * The MPN half still hits `uq_materials_org_spec_mpn` and so cannot multiply rows; the
       * `component_id` half is not unique in principle, which is why the caller takes the code
       * it finds rather than counting the rows.
       */
      .leftJoin(
        materials,
        and(
          eq(materials.orgId, bomLineItems.orgId),
          or(
            and(
              isNotNull(bomLineItems.rawMpn),
              sql`lower(${materials.specs} ->> 'mpn') = lower(trim(${bomLineItems.rawMpn}))`,
            ),
            and(
              isNotNull(bomLineItems.componentId),
              eq(materials.componentId, bomLineItems.componentId),
            ),
          ),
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
   * Mint every part of one run, in ONE transaction: one number block, one insert.
   *
   * It used to be a part at a time, each in its own transaction — 105 round trips on a 105-line
   * BOM, about nineteen seconds, almost all of it latency. Allocating in parallel was never the
   * answer: the counter is a single row and concurrent allocations serialise on its lock anyway,
   * so they would queue AND hold connections. Doing the serial thing once is what was missing.
   *
   * Atomic as a consequence, which the per-part version was not: it could leave sixty parts
   * minted and no record that the run had been cut short.
   *
   * `ON CONFLICT DO NOTHING` keeps a second press a no-op rather than a second code for one
   * part. It is why the result maps BACK by MPN rather than by position — a skipped row is
   * simply absent from `returning`, so the arrays would no longer line up.
   *
   * Numbers from the block that land on a skipped row are not reused. The series has always
   * been gap-tolerant — a rolled-back mint spent its number too — and reusing one would mean
   * holding the lock while deciding which were free.
   */
  mintMany: async (input: {
    orgId: string;
    baseUomId: string;
    membershipId: string;
    parts: ReadonlyArray<{
      itemType: MaterialItemType;
      family: string | undefined;
      mpn: string;
      name: string;
      manufacturer: string | null;
      componentId: string | null;
    }>;
  }): Promise<Map<string, string>> => {
    if (input.parts.length === 0) return new Map();
    return db.transaction(async (tx) => {
      const { shortCode, firstValue } = await allocateMaterialCodeBlock(
        tx,
        input.orgId,
        input.parts.length,
      );
      const rows = await tx.orm
        .insert(materials)
        .values(
          input.parts.map((part, index) => {
            const materialCode = formatMaterialCode(
              shortCode,
              familyFor(part.itemType, part.family),
              firstValue + index,
            );
            return {
              orgId: input.orgId,
              componentId: part.componentId,
              itemType: part.itemType,
              baseUomId: input.baseUomId,
              name: part.name,
              manufacturer: part.manufacturer,
              specs:
                part.itemType === 'component'
                  ? { mpn: part.mpn, category: part.family }
                  : { mpn: part.mpn },
              materialCode,
              materialCodeKey: materialCode.trim().toLowerCase(),
              createdByMembershipId: input.membershipId,
            };
          }),
        )
        .onConflictDoNothing()
        .returning({
          materialCode: materials.materialCode,
          mpn: sql<string>`${materials.specs} ->> 'mpn'`,
        });
      // Keyed on the MPN the caller passed, lowercased, because that is the identity the
      // conflict was decided on and the only thing both sides can agree about.
      return new Map(rows.map((row) => [row.mpn.trim().toLowerCase(), row.materialCode]));
    });
  },
});

export type MaterialCodeRepository = ReturnType<typeof createMaterialCodeRepository>;
