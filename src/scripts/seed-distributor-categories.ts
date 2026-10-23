/**
 * Load the distributor category tree and the mapping to our shared material categories.
 *
 *   features/material-categories/seed/distributor-categories.json  the DigiKey tree + Mouser names
 *   features/material-categories/seed/category-mapping.json        parents + overrides -> our codes
 *
 * Run `db:seed-material-categories` first: the mapping points at the shared material categories,
 * and this refuses to run when one is missing rather than mapping part of the tree.
 *
 * Idempotent, and the files are the truth: a re-run adds what is new, corrects a moved parent or
 * renamed category, and re-applies the mapping (clearing it from rows the file no longer maps).
 * Categories recorded at MPN lookup and not in the file are left alone. Dry by default — pass
 * `--apply` to write.
 */
import { logger } from '../config/logger.js';
import { createDbClient } from '../db/client.js';
import type { DistributorCategoryRow } from '../db/schema/index.js';
import { createDistributorCategoriesRepository } from '../features/distributor-categories/index.js';
import distributorSeed from '../features/material-categories/seed/distributor-categories.json' with { type: 'json' };
import mappingSeed from '../features/material-categories/seed/category-mapping.json' with { type: 'json' };

const apply = process.argv.includes('--apply');

type SeedDigikey = { id: number; parentId: number | null; name: string; depth: number };
type SeedMouser = {
  name: string;
  parent: { id: number; name: string } | null;
  digikeyMatch: { id: number; path: string } | null;
  needsReview: boolean;
};

const run = async (): Promise<void> => {
  const db = createDbClient();
  try {
    const digikey = distributorSeed.digikey.categories as SeedDigikey[];
    const mouser = distributorSeed.mouser.categories as SeedMouser[];
    const mappingTargets = [...mappingSeed.parents, ...mappingSeed.overrides];

    await db.transaction(async (tx) => {
      const repo = createDistributorCategoriesRepository(tx);

      const shared = await repo.sharedMaterialCategoriesByCode([
        ...new Set(mappingTargets.map((m) => m.categoryCode)),
      ]);
      const missingCodes = [...new Set(mappingTargets.map((m) => m.categoryCode))].filter(
        (code) => !shared.has(code.toLowerCase()),
      );
      if (missingCodes.length) {
        throw new Error(
          `shared material categories missing: ${missingCodes.join(', ')}. Run db:seed-material-categories --apply first.`,
        );
      }

      const existing = await repo.listAll();
      const dkByExternal = new Map(
        existing
          .filter((row) => row.source === 'digikey' && row.externalId)
          .map((row) => [row.externalId!, row]),
      );
      const mouserByName = new Map(
        existing
          .filter((row) => row.source === 'mouser')
          .map((row) => [row.name.toLowerCase(), row]),
      );
      const stats = {
        digikeyAdded: 0,
        mouserAdded: 0,
        updated: 0,
        mapped: 0,
        unmapped: 0,
      };

      // DigiKey, a level at a time, so every parent exists before its children are written.
      const depths = [...new Set(digikey.map((c) => c.depth))].sort((a, b) => a - b);
      for (const depth of depths) {
        const level = digikey.filter((c) => c.depth === depth);
        const toInsert = [];
        for (const cat of level) {
          const parentId = cat.parentId
            ? (dkByExternal.get(String(cat.parentId))?.id ?? null)
            : null;
          const row = dkByExternal.get(String(cat.id));
          if (!row) {
            toInsert.push({
              source: 'digikey' as const,
              externalId: String(cat.id),
              name: cat.name,
              parentId,
            });
          } else if (row.name !== cat.name || row.parentId !== parentId) {
            stats.updated++;
            if (apply) await repo.update(row.id, { name: cat.name, parentId });
          }
        }
        stats.digikeyAdded += toInsert.length;
        if (apply) {
          for (const row of await repo.insertMany(toInsert))
            dkByExternal.set(row.externalId!, row);
        } else {
          // A dry run still needs ids for the next level's parents; placeholders are enough.
          for (const row of toInsert)
            dkByExternal.set(row.externalId, {
              id: `dry-${row.externalId}`,
            } as DistributorCategoryRow);
        }
      }

      // Mouser rows hang under the DigiKey category they matched, else under their parent.
      const mouserInsert = [];
      for (const cat of mouser) {
        const anchor = cat.digikeyMatch?.id ?? cat.parent?.id;
        const parentId = anchor ? (dkByExternal.get(String(anchor))?.id ?? null) : null;
        const row = mouserByName.get(cat.name.toLowerCase());
        if (!row) {
          mouserInsert.push({
            source: 'mouser' as const,
            name: cat.name,
            parentId,
            needsReview: cat.needsReview,
          });
        } else if (row.parentId !== parentId || row.needsReview !== cat.needsReview) {
          stats.updated++;
          if (apply)
            await repo.update(row.id, { parentId, needsReview: cat.needsReview });
        }
      }
      stats.mouserAdded = mouserInsert.length;
      if (apply) await repo.insertMany(mouserInsert);

      // The mapping: parents and overrides only; everything below inherits.
      const mappedIds: string[] = [];
      for (const target of mappingTargets) {
        const row = dkByExternal.get(String(target.digikeyId));
        const category = shared.get(target.categoryCode.toLowerCase())!;
        if (!row)
          throw new Error(
            `mapping names an unknown DigiKey category ${target.digikeyId}`,
          );
        mappedIds.push(row.id);
        if (row.materialCategoryId !== category.id) {
          stats.mapped++;
          if (apply) await repo.update(row.id, { materialCategoryId: category.id });
        }
      }
      if (apply) stats.unmapped = await repo.clearMappingsExcept(mappedIds);

      logger.info({ ...stats, apply }, 'distributor category seed');
      if (!apply) logger.info('dry run — pass --apply to write');
    });
  } finally {
    await db.close();
  }
};

await run();
