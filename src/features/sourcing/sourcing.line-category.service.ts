import createError from 'http-errors';
import type { Logger } from 'pino';
import type { MaterialItemType } from '../../shared/constants/constants.js';
import { isFilable } from '../inventory/component-category.js';
import { toSetLineCategory } from './sourcing.dto.js';
import type { LineCategoryRepository } from './sourcing.line-category.repository.js';
import type { SetLineCategoryInput } from './sourcing.schema.js';
import type { SetLineCategoryResult } from './sourcing.types.js';

/*
 * What a line of a mechanical or other-material BOM may be filed as: the families such a BOM
 * holds. Not a component (it has no part to be one), and not a PCB or an assembly, which arrive
 * from their own fab and assembly projects.
 */
const MATERIAL_LINE_ITEM_TYPES: readonly MaterialItemType[] = [
  'mechanical',
  'consumable',
  'packing_material',
  'enclosure',
];

/**
 * Choosing the category of a BOM line by hand: to place a part the automatic filing left under
 * Other, or to correct one it placed wrongly. Factory function + DI (no classes). Stored on the line, so it belongs to this project:
 * another project with the same part decides for itself, and the shared catalogue is untouched.
 *
 * The rules it enforces:
 * 1. **Only the org's own line.** An electrical line takes a component category, whether or not a
 *    distributor found its part (one nobody stocks may still be bought from a vendor and arrive). A
 *    mechanical or other-material line takes a mechanical, consumable, packing or enclosure one.
 * 2. **Any category the line shows may be changed**, the automatic one included: the choice is the
 *    line's, so it corrects this project without touching the mapping or the shared catalogue.
 * 3. **Not once the part is in the org's inventory.** Its part code already prints a category, and
 *    changing that is the part page's job (it moves the code with it).
 * 4. **An active category the org can see**: a component category for a part, the same check a part
 *    added by hand passes.
 */
export const createLineCategoryService = (deps: {
  repo: LineCategoryRepository;
  log?: Logger;
}) => {
  const { repo, log } = deps;

  const setCategory = async (
    orgId: string,
    lineId: string,
    input: SetLineCategoryInput,
    membershipId: string,
  ): Promise<SetLineCategoryResult> => {
    const line = await repo.findLine(orgId, lineId);
    if (!line) {
      throw createError(404, 'BOM line not found', { code: 'BOM_LINE_NOT_FOUND' });
    }

    const category = await repo.findVisibleCategory(orgId, input.categoryId);
    if (!category) {
      throw createError(422, 'Category not found', {
        code: 'COMPONENT_CATEGORY_UNKNOWN',
      });
    }

    // Matched as the quotations screen matches it: by the catalogue part, or by the MPN typed.
    const material =
      line.component || line.rawMpn
        ? await repo.findOrgMaterial(orgId, line.component?.id ?? null, line.rawMpn)
        : undefined;
    if (material) {
      throw createError(
        409,
        `Already in your inventory as ${material.materialCode}. Set its category on the part page.`,
        {
          code: 'COMPONENT_CATEGORY_IN_INVENTORY',
          details: { materialId: material.id },
        },
      );
    }

    if (line.component || line.bomType === 'electrical') {
      // A part, found by a distributor or not: it arrives as a component, so a component category.
      // Named before the check: the guard narrows a refused row to nothing.
      const { name } = category;
      if (!isFilable(category)) {
        throw createError(422, `"${name}" is not an active component category`, {
          code: 'COMPONENT_CATEGORY_NOT_FILABLE',
        });
      }
    } else if (
      category.status !== 'active' ||
      !MATERIAL_LINE_ITEM_TYPES.includes(category.itemType)
    ) {
      throw createError(
        422,
        `"${category.name}" is not an active mechanical, consumable, packing or enclosure category`,
        { code: 'COMPONENT_CATEGORY_NOT_FILABLE' },
      );
    }

    await repo.setChosenCategory(orgId, lineId, category.id, membershipId);
    log?.info(
      { orgId, membershipId, lineId, bomType: line.bomType, to: category.code },
      'bom line category chosen by hand',
    );
    return toSetLineCategory(lineId, category);
  };

  return { setCategory };
};

export type LineCategoryService = ReturnType<typeof createLineCategoryService>;
