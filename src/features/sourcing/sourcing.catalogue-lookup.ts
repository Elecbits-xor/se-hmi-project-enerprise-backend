import type { Logger } from 'pino';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { DistributorCategoriesService } from '../distributor-categories/index.js';
import type { Provider } from './providers/types.js';
import type { CatalogRepository, ComponentRow } from './sourcing.catalog.repository.js';
import { toComponentInsert } from './sourcing.enrichment.service.js';

/** What a lookup tells its caller: the catalogue part, as stored. */
export type CatalogueLookupResult = ComponentRow;

/**
 * One MPN, looked up for a caller that is not a BOM: an inventory part created by hand, or the
 * catalogue backfill.
 *
 * The catalogue first: a part already known WITH a distributor category needs no call. Otherwise
 * the providers are asked in their configured order (DigiKey, then Mouser) until one knows the
 * part, and the first answer is used.
 *
 * Deliberately narrower than BOM enrichment: no prices or offers are cached, and no HSN code is
 * classified (that needs the embedding service, and enrichment fills it the first time the part
 * appears on a BOM). An EXISTING catalogue row is never rewritten here — only linked to its
 * distributor category — so a lookup cannot overwrite what the owning provider wrote.
 *
 * Never throws for a provider problem: a part the distributors do not know, or a lookup that
 * fails, simply comes back with what the catalogue already had (possibly nothing).
 */
export const createCatalogueLookup = (deps: {
  catalog: CatalogRepository;
  providers: Provider[];
  distributorCategories: DistributorCategoriesService;
  log?: Logger;
}) => {
  const { catalog, providers, distributorCategories, log } = deps;

  const lookup = async (mpn: string): Promise<CatalogueLookupResult | undefined> => {
    const mpnKey = normalizeMpn(mpn);
    const existing = await catalog.findComponentByMpnKey(mpnKey);
    if (existing?.distributorCategoryId) return existing;

    for (const provider of providers) {
      const result = await provider.fetch(mpn);
      const component = result.component;
      if (!component) continue;

      const distributorCategoryId = component.distributorCategory
        ? await distributorCategories.record(component.distributorCategory)
        : null;

      if (existing) {
        if (distributorCategoryId) {
          await catalog.setDistributorCategory(existing.id, distributorCategoryId);
        }
        log?.info(
          { mpn, source: provider.source, distributorCategoryId },
          'catalogue part linked to its distributor category',
        );
        return { ...existing, distributorCategoryId };
      }

      const created = await catalog.upsertComponent(
        toComponentInsert(
          mpnKey,
          component,
          provider.source,
          null,
          null,
          null,
          distributorCategoryId,
        ),
      );
      log?.info(
        { mpn, source: provider.source, componentId: created.id, distributorCategoryId },
        'catalogue part created from an MPN lookup',
      );
      return created;
    }

    log?.info({ mpn }, 'MPN not found at any distributor');
    return existing;
  };

  return { lookup };
};

export type CatalogueLookup = ReturnType<typeof createCatalogueLookup>;
