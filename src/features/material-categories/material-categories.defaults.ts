import {
  MATERIAL_CATEGORY_CODE_PATTERN,
  MATERIAL_ITEM_TYPES,
  type MaterialItemType,
} from '../../shared/constants/constants.js';
import mapping from './seed/category-mapping.json' with { type: 'json' };

/**
 * The shared default categories every org sees (`material_categories` rows with no `org_id`).
 *
 * Read from `seed/category-mapping.json`, the same file the distributor mapping lives in, so the
 * list a part can be filed under and the list distributor categories map to can never disagree.
 * Checked on load: a bad code or item type in the file stops the process at start-up instead of
 * failing later on the first insert.
 */
export type SharedMaterialCategory = {
  code: string;
  name: string;
  itemType: MaterialItemType;
};

const CODE = new RegExp(MATERIAL_CATEGORY_CODE_PATTERN);

export const SHARED_MATERIAL_CATEGORIES: ReadonlyArray<SharedMaterialCategory> =
  mapping.categories.map((category) => {
    if (!CODE.test(category.code)) {
      throw new Error(`category-mapping.json: invalid category code "${category.code}"`);
    }
    if (!(MATERIAL_ITEM_TYPES as readonly string[]).includes(category.itemType)) {
      throw new Error(
        `category-mapping.json: unknown item type "${category.itemType}" for ${category.code}`,
      );
    }
    return {
      code: category.code,
      name: category.name,
      itemType: category.itemType as MaterialItemType,
    };
  });
