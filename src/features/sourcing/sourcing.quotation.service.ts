import type { DistributorCategoriesService } from '../distributor-categories/index.js';
import { materialCategoryCodeOf } from '../material-categories/material-category-of.js';
import { toQuotations } from './sourcing.dto.js';
import type { QuotationRepository } from './sourcing.quotation.repository.js';
import type { Quotations } from './sourcing.types.js';

/**
 * Read-side of component sourcing: the quotations screen for one BOM file. Returns
 * the file's progress counts (derived from the lines) plus every line with its
 * resolved component and the per-provider offers (each carrying the reason its cell
 * shows). Polled by the frontend while enrichment runs; lines fill in as the worker
 * settles them.
 *
 * Each component also says which of OUR categories it files under, so the sourcing screen shows
 * the same category the part will get when it arrives as inventory.
 */
export const createQuotationService = (deps: {
  quotations: QuotationRepository;
  distributorCategories: Pick<DistributorCategoriesService, 'fileUnderMany'>;
}) => {
  const { quotations, distributorCategories } = deps;

  const getQuotations = async (orgId: string, bomFileId: string): Promise<Quotations> => {
    const lineRows = await quotations.listLines(orgId, bomFileId);
    const offers = await quotations.findOffersByLineIds(lineRows.map((l) => l.id));

    // Resolve every component referenced by a line or an offer, in one query.
    const componentIds = [
      ...new Set(
        [
          ...lineRows.map((l) => l.componentId),
          ...offers.map((o) => o.componentId),
        ].filter((id): id is string => id != null),
      ),
    ];
    const componentRows = await quotations.findComponentsByIds(componentIds);
    const materialCategories = await distributorCategories.fileUnderMany(componentRows);

    /*
     * The words for the codes the org's own parts carry. Resolved here rather than in the join
     * because the master stores a CODE: the same code can be a shared category or one the org
     * added, and which of the two a given org may see is a visibility question, not a row the
     * line can point at.
     */
    const ownPartCodes = lineRows.flatMap((line) =>
      line.materialItemType !== null
        ? [materialCategoryCodeOf(line.materialItemType, line.materialSpecs)]
        : [],
    );
    const categoryNamesByCode = await quotations.findCategoryNamesByCode(
      orgId,
      ownPartCodes,
    );

    return toQuotations(
      lineRows,
      offers,
      componentRows,
      materialCategories,
      categoryNamesByCode,
    );
  };

  return { getQuotations };
};

export type QuotationService = ReturnType<typeof createQuotationService>;
