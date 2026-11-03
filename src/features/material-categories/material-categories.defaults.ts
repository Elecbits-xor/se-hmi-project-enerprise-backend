import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MATERIAL_CATEGORY_CODE_PATTERN,
  MATERIAL_ITEM_TYPES,
  type MaterialItemType,
} from '../../shared/constants/constants.js';

/**
 * The shared default categories every org sees (`material_categories` rows with no `org_id`).
 *
 * Read from `data/category-mapping.json`, the same file the distributor mapping lives in, so the
 * list a part can be filed under and the list distributor categories map to can never disagree.
 * Checked on load: a bad code or item type in the file throws here rather than failing later on
 * the first insert.
 *
 * **Seed-time only, despite being exported from the feature's index.** The sole consumer of the
 * value is `scripts/seed/seed-material-categories.ts`; the repository imports only the TYPE,
 * which is erased. Nothing in the running server reads this file, which is why it lives in
 * `data/` with the other seed inputs and why the Docker image does not ship `data/` at all.
 *
 * It used to be a JSON module import, which compiled the file into `dist/` and made it look like
 * application surface. Read from disk now, so the data sits where data sits — at the cost that a
 * malformed file is caught when the seed runs rather than when the project builds.
 */
export type SharedMaterialCategory = {
  code: string;
  name: string;
  itemType: MaterialItemType;
};

type CategoryMappingFile = {
  categories: ReadonlyArray<{ code: string; name: string; itemType: string }>;
};

// dist/features/material-categories/*.js -> ../../../data === <app root>/data
const MAPPING_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../data/category-mapping.json',
);

const CODE = new RegExp(MATERIAL_CATEGORY_CODE_PATTERN);

const readMapping = (): CategoryMappingFile => {
  try {
    return JSON.parse(readFileSync(MAPPING_FILE, 'utf8')) as CategoryMappingFile;
  } catch (err) {
    // Naming the path is the whole point: the two ways this fails are a missing `data/`
    // directory and a typo in the JSON, and the message has to tell them apart.
    throw new Error(
      `Could not read ${MAPPING_FILE}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};

export const SHARED_MATERIAL_CATEGORIES: ReadonlyArray<SharedMaterialCategory> =
  readMapping().categories.map((category) => {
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
