import { MATERIAL_CODE_FAMILIES } from '../../shared/constants/constants.js';
import { materialCategoryCodeOf } from '../material-categories/index.js';
import type { InwardLineWithPart } from './inward.repository.js';

/**
 * The category a receipt line is (or will be) filed under, so the person receiving it sees what
 * it is before it reaches the shelf. Pure: the facts come from `readLines`, and the one answer it
 * cannot give alone (a catalogued part's distributor mapping) is handed back for the service to
 * resolve in one batch. Mirrors `classifyArrival`, the rule IQC creates the item by:
 * 1. an item the org already holds: its own category;
 * 2. a fab order (or a receipt line marked `pcb`): PCB; an assembly or box-build order: ASM;
 * 3. the sourcing BOM line's category, chosen by hand or set from the BOM's kind;
 * 4. a mechanical or other-material BOM: MEC or CSM;
 * 5. a catalogued part (linked, or named by the line's MPN): its distributor category's mapping
 *    (`resolve`);
 * 6. nothing known: none.
 */
export type LineCategoryDecision =
  | { kind: 'known'; code: string }
  | {
      kind: 'resolve';
      part: { id: string; category: string | null; distributorCategoryId: string | null };
    }
  | { kind: 'none' };

export const decideLineCategory = (row: InwardLineWithPart): LineCategoryDecision => {
  const facts = row.categoryFacts;
  if (!facts) return { kind: 'none' };
  if (facts.materialItemType) {
    return {
      kind: 'known',
      code: materialCategoryCodeOf(facts.materialItemType, facts.materialSpecs),
    };
  }
  if (facts.serviceType === 'pcb_fabrication' || row.materialKind === 'pcb') {
    return { kind: 'known', code: MATERIAL_CODE_FAMILIES.pcb };
  }
  if (facts.serviceType === 'pcb_assembly' || facts.serviceType === 'boxbuild') {
    return { kind: 'known', code: MATERIAL_CODE_FAMILIES.assembly };
  }
  if (facts.lineCategory?.status === 'active')
    return { kind: 'known', code: facts.lineCategory.code };
  if (row.bomType === 'mechanical')
    return { kind: 'known', code: MATERIAL_CODE_FAMILIES.mechanical };
  if (row.bomType === 'other')
    return { kind: 'known', code: MATERIAL_CODE_FAMILIES.consumable };
  if (facts.componentId) {
    return {
      kind: 'resolve',
      part: {
        id: facts.componentId,
        category: facts.componentCategory,
        distributorCategoryId: facts.distributorCategoryId,
      },
    };
  }
  return { kind: 'none' };
};
