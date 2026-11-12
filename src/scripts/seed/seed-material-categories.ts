/**
 * Load the shared default material categories, and retire the per-org copies they replace.
 *
 * The defaults live once, with no `org_id` (see `db/schema/material-categories.ts`); the list is
 * `data/category-mapping.json`. Before they were shared, every org got
 * its own copy of each default, and those copies now duplicate the shared rows. Materials never
 * pointed at a category row (they store the CODE in `specs.category`), so removing a copy changes
 * nothing a part reads: the same code now resolves to the shared row.
 *
 * Idempotent: a second run inserts and removes nothing. An org's own categories with codes that are
 * NOT shared are left alone. Dry by default — pass `--apply` to write.
 */
import { logger } from '../../config/logger.js';
import { createDbClient } from '../../db/client.js';
import { loadSharedMaterialCategories } from '../../features/material-categories/material-categories.defaults.js';
import { createMaterialCategoriesRepository } from '../../features/material-categories/material-categories.repository.js';

const apply = process.argv.includes('--apply');

const run = async (): Promise<void> => {
  const db = createDbClient();
  try {
    const shared = loadSharedMaterialCategories();
    const sharedCodes = shared.map((c) => c.code);
    const copies =
      await createMaterialCategoriesRepository(db).listOrgCopiesOfShared(sharedCodes);
    logger.info(
      { shared: sharedCodes.length, orgCopies: copies.length, apply },
      'material category seed',
    );

    if (!apply) {
      for (const copy of copies) {
        logger.info(
          { orgId: copy.orgId, code: copy.code, name: copy.name },
          'would remove copy',
        );
      }
      logger.info('dry run — pass --apply to write');
      return;
    }

    // One transaction: the shared rows must exist before any copy is removed, or a code would
    // briefly resolve to nothing.
    const { inserted, removed } = await db.transaction(async (tx) => {
      const repo = createMaterialCategoriesRepository(tx);
      const insertedCodes = await repo.insertSharedDefaults(shared);
      const removedCount = await repo.deleteByIds(copies.map((copy) => copy.id));
      return { inserted: insertedCodes, removed: removedCount };
    });
    logger.info({ inserted, removed }, 'material category seed complete');
  } finally {
    await db.close();
  }
};

await run();
