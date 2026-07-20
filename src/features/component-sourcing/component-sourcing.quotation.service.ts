import { toQuotations } from './component-sourcing.dto.js';
import type { QuotationRepository } from './component-sourcing.quotation.repository.js';
import type { Quotations } from './component-sourcing.types.js';

/**
 * Read-side of component sourcing: the quotations screen for one BOM file. Returns
 * the file's progress counts (derived from the lines) plus every line with its
 * resolved component and the per-provider offers (each carrying the reason its cell
 * shows). Polled by the frontend while enrichment runs; lines fill in as the worker
 * settles them.
 */
export const createQuotationService = (deps: { quotations: QuotationRepository }) => {
  const { quotations } = deps;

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

    return toQuotations(lineRows, offers, componentRows);
  };

  return { getQuotations };
};

export type QuotationService = ReturnType<typeof createQuotationService>;
