import type { DistributorCategoriesService } from '../distributor-categories/index.js';
import { decideLineCategory } from './inward.category.js';
import type { InwardLineWithPart, InwardRepository } from './inward.repository.js';

/** A line's category as the receiving screens show it. */
export type LineCategory = { code: string; name: string };

/**
 * The category each receipt line is, or will be, filed under (see `decideLineCategory`), for every
 * screen a delivery passes through: the inward, its GRN lines, and the IQC task. One mapping call
 * for every catalogued part and one name lookup, however many lines there are.
 */
export const createInwardLineCategoriesService = (deps: {
  inwardRepo: Pick<InwardRepository, 'findCategoryNames' | 'findLinesByIds'>;
  /**
   * The distributor-category mapping, for a catalogued part's category. Absent, a line shows the
   * category it is ordered or held as, and a part only known by its catalogue entry shows none.
   */
  distributorCategories?: Pick<DistributorCategoriesService, 'fileUnderMany'>;
}) => {
  const { inwardRepo, distributorCategories } = deps;

  /** The category of each line read with `readLines`, keyed by inward line id. */
  const forRows = async (
    orgId: string,
    rows: InwardLineWithPart[],
  ): Promise<Map<string, LineCategory | null>> => {
    const decisions = rows.map(decideLineCategory);
    const parts = decisions.flatMap((d) => (d.kind === 'resolve' ? [d.part] : []));
    const mapped =
      parts.length > 0 && distributorCategories
        ? await distributorCategories.fileUnderMany(parts)
        : new Map<string, { code: string; name: string }>();
    const codes = decisions.map((d) =>
      d.kind === 'known'
        ? d.code
        : d.kind === 'resolve'
          ? mapped.get(d.part.id)?.code
          : undefined,
    );
    const names = await inwardRepo.findCategoryNames(
      orgId,
      codes.filter((code): code is string => Boolean(code)),
    );
    return new Map(
      rows.map((row, index) => {
        const code = codes[index];
        return [row.id, code ? { code, name: names.get(code) ?? code } : null];
      }),
    );
  };

  /** The same, by inward line id, for screens that hold a GRN line or a task rather than the line. */
  const forLineIds = async (
    orgId: string,
    inwardLineIds: string[],
  ): Promise<Map<string, LineCategory | null>> =>
    inwardLineIds.length === 0
      ? new Map()
      : forRows(orgId, await inwardRepo.findLinesByIds(orgId, inwardLineIds));

  return { forRows, forLineIds };
};

export type InwardLineCategoriesService = ReturnType<
  typeof createInwardLineCategoriesService
>;
