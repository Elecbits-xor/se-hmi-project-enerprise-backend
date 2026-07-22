import { logger } from '../../config/logger.js';
import type {
  bomQuoteOffers,
  components,
  supplierOffers,
} from '../../db/schema/index.js';
import type { OfferReason, OfferSource } from '../../shared/constants/constants.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type {
  CatalogRepository,
  SupplierOfferRow,
} from './component-sourcing.catalog.repository.js';
import type { ClaimedLine } from './component-sourcing.line.repository.js';
import type { Provider, ProviderResult } from './providers/index.js';
import type {
  NormalizedComponent,
  NormalizedOffer,
  PriceBreak,
} from './providers/types.js';

/**
 * Enrichment orchestration for one claimed BOM line. It gathers every configured
 * provider's outcome (reusing fresh cache per provider, calling the API otherwise),
 * resolves/creates the catalog component, caches the confirmed offers, and builds
 * one frozen-offer row per provider (with its reason). It does NOT settle the line
 * or freeze the snapshot — it returns a classification + the built rows, and the
 * worker applies the retry policy + status transition (see the plan, §5).
 *
 * See docs/09-enrichment-service-plan.md for the full flow and edge cases.
 */

// How long a cached supplier_offers row stays fresh before we refetch it.
const SUPPLIER_OFFER_TTL_DAYS = 5;
const ttlExpiry = (): Date =>
  new Date(Date.now() + SUPPLIER_OFFER_TTL_DAYS * 24 * 60 * 60 * 1000);

/** A frozen-offer row for the snapshot (quote_line_id assigned by the freeze). */
export type FreezeOffer = Omit<typeof bomQuoteOffers.$inferInsert, 'quoteLineId'>;

/**
 * What `enrichLine` hands back to the worker: how the line resolved plus the
 * per-provider rows to freeze. `transient` means retry (the worker decides
 * requeue-vs-fail by attempt count, and only freezes on the terminal `failed`).
 */
export type EnrichOutcome =
  | { status: 'sourced'; componentId: string; offers: FreezeOffer[] }
  | { status: 'no_source'; offers: FreezeOffer[] }
  | { status: 'transient'; offers: FreezeOffer[] };

/** One provider's outcome for a line — from cache or a fresh API call. */
interface ProviderOutcome {
  source: OfferSource;
  result: ProviderResult;
  cached: boolean;
}

/** Reconstruct a ProviderResult from a cached supplier_offers row. */
const fromCache = (row: SupplierOfferRow): ProviderResult => ({
  reason: (row.stock ?? 0) > 0 ? null : 'out_of_stock',
  offer: {
    source: row.source,
    supplierPartNumber: row.supplierPartNumber ?? undefined,
    currency: row.currency ?? undefined,
    unitPrice: row.unitPrice != null ? Number(row.unitPrice) : undefined,
    priceBreaks: (row.priceBreaks as PriceBreak[] | null) ?? undefined,
    stock: row.stock ?? undefined,
    moq: row.moq ?? undefined,
    leadTimeDays: row.leadTimeDays ?? undefined,
    packaging: row.packaging ?? undefined,
    raw: row.raw,
  },
});

const toComponentInsert = (
  mpnKey: string,
  owner: NormalizedComponent,
  primarySource: OfferSource,
): typeof components.$inferInsert => ({
  mpnKey,
  mpn: owner.mpn,
  manufacturer: owner.manufacturer,
  primarySource,
  description: owner.description,
  detailedDescription: owner.detailedDescription,
  category: owner.category,
  lifecycleStatus: owner.lifecycleStatus,
  datasheetUrl: owner.datasheetUrl,
  imageUrl: owner.imageUrl,
  productUrl: owner.productUrl,
  rohsStatus: owner.rohsStatus,
  reachStatus: owner.reachStatus,
  eccn: owner.eccn,
  htsusCode: owner.htsusCode,
  lastEnrichedAt: new Date(),
});

const toOfferInsert = (
  componentId: string,
  offer: NormalizedOffer,
): typeof supplierOffers.$inferInsert => ({
  componentId,
  source: offer.source,
  supplierPartNumber: offer.supplierPartNumber,
  currency: offer.currency,
  unitPrice: offer.unitPrice != null ? String(offer.unitPrice) : undefined,
  priceBreaks: offer.priceBreaks,
  stock: offer.stock,
  moq: offer.moq,
  leadTimeDays: offer.leadTimeDays,
  packaging: offer.packaging,
  raw: offer.raw,
  fetchedAt: new Date(),
  expiresAt: ttlExpiry(),
});

/** Whether an outcome is a real offer (priced or out-of-stock) vs not_found/error. */
const isOfferReason = (reason: OfferReason | null): boolean =>
  reason === null || reason === 'out_of_stock';

export const createEnrichmentService = (deps: {
  catalog: CatalogRepository;
  providers: Provider[];
}) => {
  const { catalog, providers } = deps;

  /** Build the snapshot row for one provider's outcome (offer fields or nulls). */
  const toFreezeOffer = (
    line: ClaimedLine,
    componentId: string | null,
    outcome: ProviderOutcome,
    sourceRefId: string | undefined,
  ): FreezeOffer => {
    const offer = outcome.result.offer;
    return {
      orgId: line.orgId,
      componentId,
      source: outcome.source,
      sourceRefId,
      reason: outcome.result.reason, // null = priced; else the coded reason
      quantity: line.quantity,
      currency: offer?.currency,
      unitPrice: offer?.unitPrice != null ? String(offer.unitPrice) : undefined,
      priceBreaks: offer?.priceBreaks,
      stock: offer?.stock,
      moq: offer?.moq,
      leadTimeDays: offer?.leadTimeDays,
    };
  };

  const enrichLine = async (line: ClaimedLine): Promise<EnrichOutcome> => {
    const mpnKey = normalizeMpn(line.rawMpn);

    // 1) DB-first resolve + per-provider fresh cache.
    const existing = await catalog.findComponentByMpnKey(mpnKey);
    const freshOffers = existing ? await catalog.findFreshOffers(existing.id) : [];
    const freshBySource = new Map(freshOffers.map((o) => [o.source, o]));

    // 2) Per provider: reuse fresh cache, or call the API. (The "partial cache"
    //    fix — every configured provider is represented, never just the cached one.)
    const settled = await Promise.allSettled(
      providers.map(async (p): Promise<ProviderOutcome> => {
        const cached = freshBySource.get(p.source);
        if (cached) return { source: p.source, result: fromCache(cached), cached: true };
        return { source: p.source, result: await p.fetch(line.rawMpn), cached: false };
      }),
    );

    const outcomes: ProviderOutcome[] = settled.map((s, i) =>
      s.status === 'fulfilled'
        ? s.value
        : // A provider should never throw (it returns a reason), but a bug might —
          // treat it as a transient server_error rather than aborting the line.
          {
            source: providers[i].source,
            result: { reason: 'server_error' },
            cached: false,
          },
    );

    // No configured providers -> nothing determinate this run; leave the line to
    // retry rather than falsely marking it no_source (the `every([]) === true` trap).
    if (outcomes.length === 0) return { status: 'transient', offers: [] };

    // 3) Resolve/create the component. Write it only when CREATING, or when the
    //    OWNING provider (current primary_source) was the one freshly fetched — never
    //    from a lower-preference provider we happened to fetch, which would downgrade
    //    a richer existing row. On a full cache hit we leave it as-is (plan §4/Q4).
    let component = existing;
    const owner = outcomes.find((o) => !o.cached && o.result.component);
    if (
      owner?.result.component &&
      (!existing || owner.source === existing.primarySource)
    ) {
      component = await catalog.upsertComponent(
        toComponentInsert(mpnKey, owner.result.component, owner.source),
      );
    }

    // 4) Cache freshly-fetched real offers (priced / out_of_stock) and remember the
    //    supplier_offers row id for provenance on the snapshot.
    const sourceRefBySource = new Map<string, string>();
    for (const outcome of outcomes) {
      if (outcome.cached) {
        const row = freshBySource.get(outcome.source);
        if (row) sourceRefBySource.set(outcome.source, row.id);
        continue;
      }
      const { reason, offer } = outcome.result;
      if (component && offer && isOfferReason(reason)) {
        const row = await catalog.upsertOffer(toOfferInsert(component.id, offer));
        sourceRefBySource.set(outcome.source, row.id);
      }
    }

    // 5) Build one frozen-offer row per provider outcome.
    const componentId = component?.id ?? null;
    const offers = outcomes.map((o) =>
      toFreezeOffer(line, componentId, o, sourceRefBySource.get(o.source)),
    );

    // 6) Classify (see plan §5). `sourced` requires a real offer this run, not just
    //    a pre-existing component.
    const hasOffer = outcomes.some((o) => isOfferReason(o.result.reason));
    if (hasOffer && component) {
      logger.info(
        { mpn: line.rawMpn, componentId: component.id, offers: offers.length },
        'line sourced',
      );
      return { status: 'sourced', componentId: component.id, offers };
    }
    if (outcomes.every((o) => o.result.reason === 'not_found')) {
      logger.info({ mpn: line.rawMpn }, 'line no_source (no provider carries it)');
      return { status: 'no_source', offers };
    }
    logger.warn({ mpn: line.rawMpn, attempts: line.attempts }, 'line transient failure');
    return { status: 'transient', offers };
  };

  return { enrichLine };
};

export type EnrichmentService = ReturnType<typeof createEnrichmentService>;
