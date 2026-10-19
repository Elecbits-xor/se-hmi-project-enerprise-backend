import type { Logger } from 'pino';
import type { MaterialCategoryRow } from '../../db/schema/index.js';
import type {
  ComponentCategorySource,
  OfferProviderSource,
} from '../../shared/constants/constants.js';
import { fileComponentWithSource } from '../inventory/component-category.js';
import {
  isDistributorCategoryDuplicate,
  mappedMaterialCategory,
  type DistributorCategoriesRepository,
} from './distributor-categories.repository.js';

/** The category a part files under, and which step of the filing rule gave it. */
export type FiledCategory = {
  code: string;
  name: string;
  source: ComponentCategorySource;
};

/**
 * What a distributor said a part is, as the provider read it from the API.
 *
 * DigiKey reports the whole path from its top-level category down to the leaf, with ids; Mouser
 * reports one leaf name and nothing above it.
 */
export type ReportedCategory =
  | { source: 'digikey'; path: Array<{ externalId: string; name: string }> }
  | { source: 'mouser'; name: string };

/**
 * Distributor categories: recording what a lookup reports, and resolving it to one of our shared
 * material categories.
 *
 * RECORD never fails a lookup over a category. A DigiKey category not yet known is added with its
 * real parents (the response carries them). A Mouser name not yet known is added under the DigiKey
 * category of the same name when exactly one exists, else with no parent — and either way flagged
 * for review, because a guess about Mouser's naming should be looked at once by a person.
 *
 * RESOLVE walks up from the part's category to the first row carrying a mapping. Every subcategory
 * inherits its parent's mapping; an override lower down wins because it is reached first.
 */
export const createDistributorCategoriesService = (deps: {
  repo: DistributorCategoriesRepository;
  log?: Logger;
}) => {
  const { repo, log } = deps;

  /** Insert, or — when a concurrent lookup inserted the same row first — read theirs. */
  const insertOrReread = async (
    insert: () => Promise<{ id: string }>,
    reread: () => Promise<{ id: string } | undefined>,
  ): Promise<string> => {
    try {
      return (await insert()).id;
    } catch (err) {
      if (!isDistributorCategoryDuplicate(err)) throw err;
      const winner = await reread();
      if (!winner) throw err;
      return winner.id;
    }
  };

  const recordDigikey = async (
    path: Array<{ externalId: string; name: string }>,
  ): Promise<string | null> => {
    let parentId: string | null = null;
    for (const node of path) {
      const existing = await repo.findByExternalId('digikey', node.externalId);
      if (existing) {
        parentId = existing.id;
        continue;
      }
      const parentForInsert: string | null = parentId;
      parentId = await insertOrReread(
        () =>
          repo.insert({
            source: 'digikey',
            externalId: node.externalId,
            name: node.name,
            parentId: parentForInsert,
          }),
        () => repo.findByExternalId('digikey', node.externalId),
      );
      log?.info(
        { externalId: node.externalId, name: node.name },
        'new DigiKey category recorded',
      );
    }
    return parentId;
  };

  const recordMouser = async (name: string): Promise<string> => {
    const existing = await repo.findMouserByName(name);
    if (existing) return existing.id;
    const sameName = await repo.findDigikeyByName(name);
    // Two DigiKey rows with this name means the name is ambiguous: leave it unplaced, not guessed.
    const parentId = sameName.length === 1 ? sameName[0]!.id : null;
    const id = await insertOrReread(
      () => repo.insert({ source: 'mouser', name, parentId, needsReview: true }),
      () => repo.findMouserByName(name),
    );
    log?.info(
      { name, placed: parentId !== null },
      'new Mouser category recorded for review',
    );
    return id;
  };

  /** The distributor category row for what a lookup reported, created if new; null if none. */
  const record = async (reported: ReportedCategory): Promise<string | null> => {
    if (reported.source === 'digikey') {
      return reported.path.length ? recordDigikey(reported.path) : null;
    }
    const name = reported.name.trim();
    return name ? recordMouser(name) : null;
  };

  /** The shared material category this distributor category files under, if any is mapped. */
  const resolve = async (
    distributorCategoryId: string,
  ): Promise<MaterialCategoryRow | undefined> =>
    mappedMaterialCategory(repo, distributorCategoryId);

  /**
   * The category as a person reads it: whose it is, and its names from the top level down to it
   * ("Discrete Semiconductor Products", "Diodes", "Zener", "Single Zener Diodes"). Shown beside
   * the material category it resolves to, so a wrong filing can be traced to its mapping.
   */
  const describe = async (
    distributorCategoryId: string,
  ): Promise<{ source: OfferProviderSource; path: string[] } | undefined> => {
    const chain = await repo.ancestry(distributorCategoryId);
    const leaf = chain[0];
    if (!leaf) return undefined;
    return { source: leaf.source, path: chain.map((row) => row.name).reverse() };
  };

  /**
   * What each part files under, by the same rule a part added to inventory uses: its distributor
   * category's mapping, else its category text, else `Oth`. For a list of parts at once, keyed by
   * the `id` given, with which step gave each answer.
   */
  const fileUnderMany = async (
    parts: ReadonlyArray<{
      id: string;
      distributorCategoryId: string | null;
      category: string | null;
    }>,
  ): Promise<Map<string, FiledCategory>> => {
    if (parts.length === 0) return new Map();
    const tree = await repo.withAncestors(
      parts
        .map((part) => part.distributorCategoryId)
        .filter((id): id is string => id !== null),
    );
    // The nearest mapped row up the chain decides, as in `mappedMaterialCategory`.
    const mappedIdOf = (id: string | null): string | undefined => {
      // `seen` stops a walk that would loop, should a bad edit ever make a row its own ancestor.
      const seen = new Set<string>();
      for (let next = id; next && !seen.has(next); ) {
        seen.add(next);
        const row = tree.get(next);
        if (!row) return undefined;
        if (row.materialCategoryId) return row.materialCategoryId;
        next = row.parentId;
      }
      return undefined;
    };
    const mappedIds = new Map(
      parts.map((part) => [part.id, mappedIdOf(part.distributorCategoryId)]),
    );
    const mapped = new Map(
      (
        await repo.findMaterialCategories(
          [...mappedIds.values()].filter((id): id is string => id !== undefined),
        )
      ).map((row) => [row.id, row]),
    );

    const filed = parts.map((part) => {
      const mappedId = mappedIds.get(part.id);
      return {
        id: part.id,
        ...fileComponentWithSource(
          mappedId ? mapped.get(mappedId) : undefined,
          part.category,
        ),
      };
    });
    const names = await repo.sharedMaterialCategoriesByCode(filed.map((f) => f.code));
    return new Map<string, FiledCategory>(
      filed.map(({ id, code, source }) => [
        id,
        { code, name: names.get(code.toLowerCase())?.name ?? code, source },
      ]),
    );
  };

  return { record, resolve, describe, fileUnderMany };
};

export type DistributorCategoriesService = ReturnType<
  typeof createDistributorCategoriesService
>;
