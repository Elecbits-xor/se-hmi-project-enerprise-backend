import {
  MATERIAL_CATEGORY_FALLBACK_CODE,
  MATERIAL_CODE_FAMILIES,
  type MaterialItemType,
} from '../../shared/constants/constants.js';

/**
 * The material category a stored part counts as: a component's own `specs.category`, every other
 * kind its family (`PCB`, `ENC`…). The one answer to "what category is this item", so a storage
 * rule judges a part by the same code its material code prints.
 */
export const materialCategoryCodeOf = (
  itemType: MaterialItemType,
  specs: unknown,
): string => {
  if (itemType !== 'component') return MATERIAL_CODE_FAMILIES[itemType];
  const category =
    specs && typeof specs === 'object'
      ? (specs as { category?: unknown }).category
      : undefined;
  return typeof category === 'string' && category
    ? category
    : MATERIAL_CATEGORY_FALLBACK_CODE;
};
