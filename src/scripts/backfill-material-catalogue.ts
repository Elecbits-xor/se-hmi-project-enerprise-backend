/**
 * File existing component parts the way a new one is filed now.
 *
 * Until inventory create asked the distributors, a part typed in by hand was linked to the
 * catalogue only when the catalogue already knew its MPN — so most parts carry an MPN, no
 * catalogue link, and the `Oth` category. For each such part this:
 *
 *   1. finds its catalogue entry, asking the distributors about MPNs the catalogue lacks (only
 *      with `--lookup N`, and at most N of them: each is a rate-limited API call);
 *   2. links the part to that entry, when it has no link yet;
 *   3. moves a part out of `Oth` to the category its distributor category maps to, through the
 *      same service call as a manual edit — so the part code moves with it (`EL-Oth-0000012` ->
 *      `EL-Dio-0000012`), and each move is logged with the old and new code.
 *
 * A part already filed under a real category keeps it: categories are fixed once set.
 *
 *   --lookup N   ask the distributors about up to N MPNs (writes catalogue rows, even on a dry run:
 *                they are shared platform data, and a lookup is too costly to throw away)
 *   --org <id>   one org only
 *   --apply      write the parts; without it, report what would change
 */
import { parseArgs } from 'node:util';
import { logger } from '../config/logger.js';
import { createDbClient } from '../db/client.js';
import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../features/distributor-categories/index.js';
import { fileComponentUnder } from '../features/inventory/component-category.js';
import { createInventoryRepository } from '../features/inventory/inventory.repository.js';
import { createInventoryService } from '../features/inventory/inventory.service.js';
import { withMaterialFamily } from '../features/org-codes/material-code.js';
import { getConfiguredProviders } from '../features/sourcing/providers/index.js';
import { createCatalogRepository } from '../features/sourcing/sourcing.catalog.repository.js';
import { createCatalogueLookup } from '../features/sourcing/sourcing.catalogue-lookup.js';
import { normalizeMpn } from '../shared/helpers/helpers.js';

const { values: args } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    lookup: { type: 'string', default: '0' },
    org: { type: 'string' },
  },
});
const apply = args.apply;
const lookupBudget = Number(args.lookup);
if (!Number.isInteger(lookupBudget) || lookupBudget < 0) {
  throw new Error(`--lookup must be a whole number, got "${args.lookup}"`);
}

type CatalogueEntry = {
  id: string;
  category: string | null;
  distributorCategoryId: string | null;
};

const run = async (): Promise<void> => {
  const db = createDbClient();
  try {
    const repo = createInventoryRepository(db);
    const catalog = createCatalogRepository(db);
    const distributorCategories = createDistributorCategoriesService({
      repo: createDistributorCategoriesRepository(db),
      log: logger,
    });
    const lookup = createCatalogueLookup({
      catalog,
      providers: getConfiguredProviders(),
      distributorCategories,
      log: logger,
    });
    const inventory = createInventoryService({
      repo,
      db,
      log: logger,
      distributorCategories,
    });

    const candidates = await repo.listCatalogueBackfillCandidates(args.org);
    logger.info(
      { candidates: candidates.length, lookupBudget, org: args.org, apply },
      'catalogue backfill',
    );

    // The same MPN is often held by several orgs: one answer per MPN, and one lookup at most.
    const entries = new Map<string, CatalogueEntry | undefined>();
    let lookupsLeft = lookupBudget;
    const entryFor = async (mpn: string): Promise<CatalogueEntry | undefined> => {
      const mpnKey = normalizeMpn(mpn);
      if (entries.has(mpnKey)) return entries.get(mpnKey);
      let entry = await repo.findCatalogueComponentByMpnKey(mpnKey);
      if (!entry?.distributorCategoryId && lookupsLeft > 0) {
        lookupsLeft -= 1;
        entry = (await lookup.lookup(mpn)) ?? entry;
      }
      entries.set(mpnKey, entry);
      return entry;
    };

    const stats = { linked: 0, refiled: 0, unchanged: 0, notCatalogued: 0, failed: 0 };
    const moves = new Map<string, number>();
    for (const part of candidates) {
      try {
        const entry = await entryFor(part.mpn);
        if (!entry) {
          stats.notCatalogued += 1;
          continue;
        }

        const willLink = part.componentId === null;
        const mapped = entry.distributorCategoryId
          ? await distributorCategories.resolve(entry.distributorCategoryId)
          : undefined;
        const target = fileComponentUnder(mapped, entry.category);
        const willRefile = part.category === 'Oth' && target !== 'Oth';
        if (!willLink && !willRefile) {
          stats.unchanged += 1;
          continue;
        }

        if (willRefile) {
          const move = `Oth -> ${target}`;
          moves.set(move, (moves.get(move) ?? 0) + 1);
        }
        logger.info(
          {
            orgId: part.orgId,
            mpn: part.mpn,
            link: willLink ? entry.id : undefined,
            code: willRefile
              ? `${part.materialCode} -> ${withMaterialFamily(part.materialCode, target) ?? part.materialCode}`
              : undefined,
          },
          apply ? 'filing part' : 'would file part',
        );
        if (apply) {
          if (willLink) await repo.linkComponent(part.orgId, part.id, entry.id);
          if (willRefile) {
            await inventory.updateItem(part.orgId, part.id, {
              specs: { category: target },
            });
          }
        }
        if (willLink) stats.linked += 1;
        if (willRefile) stats.refiled += 1;
      } catch (err) {
        // One part that will not file (a code clash, a provider error) must not stop the rest.
        stats.failed += 1;
        logger.warn({ err, materialId: part.id, mpn: part.mpn }, 'part not filed');
      }
    }

    logger.info(
      {
        ...stats,
        moves: Object.fromEntries(moves),
        lookupsUsed: lookupBudget - lookupsLeft,
        apply,
      },
      'catalogue backfill complete',
    );
    if (!apply) logger.info('dry run — pass --apply to write');
  } finally {
    await db.close();
  }
};

await run();
