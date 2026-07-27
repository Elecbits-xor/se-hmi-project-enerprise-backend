import { and, asc, eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  components,
} from '../../db/schema/index.js';
import type {
  EnrichmentStatus,
  OfferFlag,
  OfferReason,
  OfferSource,
} from '../../shared/constants/constants.js';

/**
 * Read model for the quotations screen (per BOM file): every line with its status,
 * its resolved component, and one row per provider it was quoted against (with the
 * reason each cell shows). Assembly happens in the service/DTO; this file just runs
 * the three scoped queries.
 */
export interface QuoteLineRow {
  id: string;
  position: number;
  rawMpn: string;
  manufacturerHint: string | null;
  descriptionHint: string | null;
  designatorHint: string | null;
  quantity: number;
  status: EnrichmentStatus;
  componentId: string | null;
  error: string | null;
}

export interface QuoteOfferRow {
  bomLineItemId: string;
  offerId: string;
  selectedOfferId: string | null;
  componentId: string | null;
  source: string;
  reason: OfferReason | null;
  currency: string | null;
  unitPrice: string | null;
  quantity: number;
  adjustedQty: number | null;
  stock: number | null;
  moq: number | null;
  packaging: string | null;
  leadTimeDays: number | null;
  priceBreaks: unknown;
  flags: OfferFlag[];
}

export interface QuoteComponentRow {
  id: string;
  mpn: string;
  manufacturer: string;
  primarySource: OfferSource | null;
  description: string | null;
  detailedDescription: string | null;
  category: string | null;
  datasheetUrl: string | null;
  imageUrl: string | null;
  productUrl: string | null;
  lifecycleStatus: string | null;
  rohsStatus: string | null;
  eccn: string | null;
  htsusCode: string | null;
}

export const createQuotationRepository = (db: DbClient) => ({
  /** All lines of a BOM file, in BOM order (org-scoped). */
  listLines: async (orgId: string, bomFileId: string): Promise<QuoteLineRow[]> =>
    db.orm
      .select({
        id: bomLineItems.id,
        position: bomLineItems.position,
        rawMpn: bomLineItems.rawMpn,
        manufacturerHint: bomLineItems.manufacturerHint,
        descriptionHint: bomLineItems.descriptionHint,
        designatorHint: bomLineItems.designatorHint,
        quantity: bomLineItems.quantity,
        status: bomLineItems.enrichmentStatus,
        componentId: bomLineItems.componentId,
        error: bomLineItems.error,
      })
      .from(bomLineItems)
      .where(and(eq(bomLineItems.orgId, orgId), eq(bomLineItems.bomFileId, bomFileId)))
      .orderBy(asc(bomLineItems.position), asc(bomLineItems.id)),

  /** The frozen per-provider offers for the given lines, with the selected id. */
  findOffersByLineIds: async (bomLineItemIds: string[]): Promise<QuoteOfferRow[]> => {
    if (bomLineItemIds.length === 0) return [];
    return db.orm
      .select({
        bomLineItemId: bomQuoteLines.bomLineItemId,
        offerId: bomQuoteOffers.id,
        selectedOfferId: bomQuoteLines.selectedOfferId,
        componentId: bomQuoteOffers.componentId,
        source: bomQuoteOffers.source,
        reason: bomQuoteOffers.reason,
        currency: bomQuoteOffers.currency,
        unitPrice: bomQuoteOffers.unitPrice,
        quantity: bomQuoteOffers.quantity,
        adjustedQty: bomQuoteOffers.adjustedQty,
        stock: bomQuoteOffers.stock,
        moq: bomQuoteOffers.moq,
        packaging: bomQuoteOffers.packaging,
        leadTimeDays: bomQuoteOffers.leadTimeDays,
        priceBreaks: bomQuoteOffers.priceBreaks,
        flags: bomQuoteOffers.flags,
      })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteOffers.quoteLineId, bomQuoteLines.id))
      .where(inArray(bomQuoteLines.bomLineItemId, bomLineItemIds));
  },

  /** Display fields for the given component ids. */
  findComponentsByIds: async (ids: string[]): Promise<QuoteComponentRow[]> => {
    if (ids.length === 0) return [];
    return db.orm
      .select({
        id: components.id,
        mpn: components.mpn,
        manufacturer: components.manufacturer,
        primarySource: components.primarySource,
        description: components.description,
        detailedDescription: components.detailedDescription,
        category: components.category,
        datasheetUrl: components.datasheetUrl,
        imageUrl: components.imageUrl,
        productUrl: components.productUrl,
        lifecycleStatus: components.lifecycleStatus,
        rohsStatus: components.rohsStatus,
        eccn: components.eccn,
        htsusCode: components.htsusCode,
      })
      .from(components)
      .where(inArray(components.id, ids));
  },
});

export type QuotationRepository = ReturnType<typeof createQuotationRepository>;
