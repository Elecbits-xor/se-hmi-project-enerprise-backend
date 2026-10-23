import type { DistributorCategoriesService } from '../distributor-categories/index.js';
import { logger } from '../../config/logger.js';
import type {
  bomQuoteOffers,
  components,
  supplierOffers,
} from '../../db/schema/index.js';
import type {
  HsnCodeReason,
  OfferReason,
  OfferSource,
} from '../../shared/constants/constants.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import { mslCodeFromSupplier } from '../msl/index.js';
import type { HsnService } from '../mpn/mpn.hsn.service.js';
import type {
  CatalogRepository,
  SupplierOfferRow,
} from './sourcing.catalog.repository.js';
import type { ClaimedLine } from './sourcing.line.repository.js';
import { type SelectedVariation, selectVariation } from './sourcing.variation.js';
import type { Provider, ProviderResult } from './providers/index.js';
import type { NormalizedComponent, NormalizedVariation } from './providers/types.js';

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
// `quotedByOrgId` is omitted alongside `quoteLineId`: both are stamped by the repository. That a
// distributor price belongs to the default vendor is a storage fact, not something enrichment
// decides, so the service has no reason to carry it.
export type FreezeOffer = Omit<
  typeof bomQuoteOffers.$inferInsert,
  'quoteLineId' | 'quotedByOrgId'
>;

/**
 * What `enrichLine` hands back to the worker: how the line resolved plus the
 * per-provider rows to freeze. `transient` means retry (the worker decides
 * requeue-vs-fail by attempt count, and only freezes on the terminal `failed`).
 */
export type EnrichOutcome =
  | { status: 'sourced'; componentId: string; offers: FreezeOffer[] }
  | { status: 'no_source'; offers: FreezeOffer[] }
  | { status: 'transient'; offers: FreezeOffer[] }
  // Terminal failure the worker records verbatim (no retry) — `reason` is the cause,
  // e.g. 'not_configured' when no distributor providers are set up.
  | { status: 'failed'; reason: string };

/** One provider's outcome for a line — from cache or a fresh API call. */
interface ProviderOutcome {
  source: OfferSource;
  result: ProviderResult;
  cached: boolean;
}

/**
 * Reconstruct a ProviderResult from a cached supplier_offers row. A cached row
 * means the part was FOUND (reason null); the per-line out_of_stock / no_price is
 * re-derived by the selector from the stored variations, so it isn't baked in here.
 * `component` is left unset — on a cache hit the existing catalog row is reused.
 */
const fromCache = (row: SupplierOfferRow): ProviderResult => ({
  reason: null,
  variations: (row.variations as NormalizedVariation[] | null) ?? undefined,
  currency: row.currency ?? undefined,
  leadTimeDays: row.leadTimeDays ?? undefined,
  stock: row.stock ?? undefined, // product-level total; drives the no_price/out_of_stock split
  raw: row.raw,
});

export const toComponentInsert = (
  mpnKey: string,
  owner: NormalizedComponent,
  primarySource: OfferSource,
  hsnCode: string | null,
  hsnCodeReason: HsnCodeReason | null,
  mslLevelId: string | null,
  distributorCategoryId: string | null = null,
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
  // Both halves of the moisture answer: what the supplier said, and the level it resolved to.
  mslRaw: owner.mslRaw,
  mslLevelId,
  eccn: owner.eccn,
  htsusCode: owner.htsusCode,
  hsnCode,
  hsnCodeReason,
  distributorCategoryId,
  lastEnrichedAt: new Date(),
});

// Cache the whole variation set (quantity-agnostic). Currency + lead time are
// offer/product-level; the per-variation price/stock/MOQ live inside `variations`.
const toOfferInsert = (
  componentId: string,
  source: OfferSource,
  result: ProviderResult,
): typeof supplierOffers.$inferInsert => ({
  componentId,
  source,
  currency: result.currency,
  leadTimeDays: result.leadTimeDays,
  stock: result.stock,
  variations: result.variations,
  raw: result.raw,
  fetchedAt: new Date(),
  expiresAt: ttlExpiry(),
});

/** Whether an outcome is a real offer (priced or out-of-stock) vs the rest. */
const isOfferReason = (reason: OfferReason | null): boolean =>
  reason === null || reason === 'out_of_stock';

/** One provider outcome resolved for THIS line: the effective per-line reason and,
 *  when there is one, the variation chosen at the line's quantity. */
interface ResolvedOutcome {
  source: OfferSource;
  cached: boolean;
  reason: OfferReason | null;
  selected?: SelectedVariation;
  currency?: string;
  leadTimeDays?: number;
}

/**
 * Resolve a provider outcome for the line's quantity. A provider-level failure
 * (not_found / transient) has nothing to select. A found part runs through
 * `selectVariation`: no priceable variation → look at the product-level stock to tell
 * an out-of-stock part (explicit 0 → `out_of_stock`) from a truly unpriceable one
 * (stock present or unknown → `no_price`); otherwise the chosen variation, with a
 * hard-zero variation stock mapped to `out_of_stock` and a partial shortfall / MOQ
 * bump carried as flags on a still-priced offer.
 */
const resolveOutcome = (outcome: ProviderOutcome, qty: number): ResolvedOutcome => {
  const { reason, variations, currency, leadTimeDays, stock } = outcome.result;
  const base = { source: outcome.source, cached: outcome.cached, currency, leadTimeDays };
  if (reason !== null) return { ...base, reason };

  const selection = selectVariation(variations ?? [], qty);
  if (selection.kind === 'no_price') {
    // Nothing orderable-with-a-price. Only an EXPLICIT product-level zero means
    // out-of-stock; stock present (or unknown) means it's genuinely unpriceable.
    return { ...base, reason: stock === 0 ? 'out_of_stock' : 'no_price' };
  }

  const offer = selection.offer;
  return { ...base, reason: offer.outOfStock ? 'out_of_stock' : null, selected: offer };
};

/** Build the frozen snapshot row from a resolved outcome (price fields or nulls). */
const toFreezeOffer = (
  line: ClaimedLine,
  componentId: string | null,
  r: ResolvedOutcome,
  orderQty: number,
  sourceRefId: string | undefined,
): FreezeOffer => {
  const s = r.selected;
  return {
    orgId: line.orgId,
    componentId,
    source: r.source,
    sourceRefId,
    reason: r.reason, // null = priced; else the coded reason
    quantity: orderQty, // real order qty: per-board qty × the project's board count
    adjustedQty: s?.adjustedQty, // qty actually priced at (bumped to MOQ if flagged)
    currency: r.currency,
    // The variation's tier price is what we PAY — a sourced cost, whatever it is named on the
    // provider payload.
    sourcedUnitCost: s ? String(s.unitPrice) : undefined,
    priceBreaks: s?.priceBreaks,
    stock: s?.stock,
    moq: s?.moq,
    // The provider's own wording. The catalogue snapshot is resolved at freeze time, where the
    // packaging catalogue is reachable — see `freezeQuote`.
    supplierPackaging: s?.packaging,
    leadTimeDays: r.leadTimeDays,
    flags: s?.flags ?? [],
  };
};

export const createEnrichmentService = (deps: {
  catalog: CatalogRepository;
  providers: Provider[];
  hsn: HsnService;
  // Records the part's distributor category so its material category can be worked out.
  distributorCategories?: DistributorCategoriesService;
}) => {
  const { catalog, providers, hsn, distributorCategories } = deps;

  /**
   * The distributor category row for a part, recorded if new. Never fails enrichment: a part with
   * no recorded category still sources and prices; it only files under `Oth` until it has one.
   */
  const recordDistributorCategory = async (
    component: NormalizedComponent,
  ): Promise<string | null> => {
    if (!distributorCategories || !component.distributorCategory) return null;
    try {
      return await distributorCategories.record(component.distributorCategory);
    } catch (err) {
      logger.warn({ err, mpn: component.mpn }, 'distributor category not recorded');
      return null;
    }
  };

  /**
   * The supplier's moisture wording turned into a `global_msl_levels` id.
   *
   * Memoised for the life of the service: a run enriches many parts and they share a handful of
   * levels, so this is a few reads rather than one per component. The map holds the misses too —
   * a wording we cannot place is worth looking up once, not once per part.
   *
   * An unrecognised string returns null and says so in the log. It never invents a level: one
   * nobody can tell from a real one is how a reel eventually gets baked by a number somebody
   * mistyped.
   */
  const mslLevelIds = new Map<string, string | null>();
  const resolveMslLevelId = async (raw: string | undefined): Promise<string | null> => {
    const code = mslCodeFromSupplier(raw);
    if (!code) {
      if (raw?.trim()) {
        logger.warn(
          { mslRaw: raw },
          'unrecognised moisture sensitivity level — left unresolved',
        );
      }
      return null;
    }

    const cached = mslLevelIds.get(code);
    if (cached !== undefined) return cached;

    const id = (await catalog.findMslLevelIdByCode(code)) ?? null;
    if (!id)
      logger.warn({ mslCode: code, mslRaw: raw }, 'no such moisture sensitivity level');
    mslLevelIds.set(code, id);
    return id;
  };

  /**
   * Classify a part into an HSN code + its provenance (`codeReason`). Never throws
   * (classify itself falls back to a default), so a classification failure can't
   * break storing the component. The code is always non-null; `codeReason` says
   * whether it's a real verdict to keep or a failure-default to re-try later.
   */
  const resolveHsnCode = async (
    owner: NormalizedComponent,
  ): Promise<{ hsnCode: string; hsnCodeReason: HsnCodeReason }> => {
    const description = owner.description || owner.detailedDescription;
    const classification = await hsn.classify({ description });
    return { hsnCode: classification.hsnCode, hsnCodeReason: classification.codeReason };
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

    // No configured providers -> we can never source this line; retrying is futile
    // (provider config is static for the process' lifetime) and would burn attempts to
    // a meaningless 'unknown error'. Fail it once with an explicit, operator-facing
    // reason. NOT no_source (that means "sourced but nothing quotable"); this is a
    // deployment misconfiguration, so the message must say so.
    if (outcomes.length === 0) return { status: 'failed', reason: 'not_configured' };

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
      // Classify when we have no code yet, OR the stored one is a transient-failure
      // default (default_error) — a matched / default_no_match verdict is kept as-is.
      // The embedding call is external and rate-limited, so we don't re-run it for a
      // code we already trust.
      let hsnCode = existing?.hsnCode ?? null;
      let hsnCodeReason = existing?.hsnCodeReason ?? null;
      if (!hsnCode || hsnCodeReason === 'default_error') {
        ({ hsnCode, hsnCodeReason } = await resolveHsnCode(owner.result.component));
      }
      component = await catalog.upsertComponent(
        toComponentInsert(
          mpnKey,
          owner.result.component,
          owner.source,
          hsnCode,
          hsnCodeReason,
          await resolveMslLevelId(owner.result.component.mslRaw),
          await recordDistributorCategory(owner.result.component),
        ),
      );
    }

    // 4) Cache any freshly-found part (has variations) and remember the
    //    supplier_offers row id for provenance. The cache is quantity-agnostic, so we
    //    store it regardless of this line's per-qty outcome; errors/not-found don't cache.
    const sourceRefBySource = new Map<string, string>();
    for (const outcome of outcomes) {
      if (outcome.cached) {
        const row = freshBySource.get(outcome.source);
        if (row) sourceRefBySource.set(outcome.source, row.id);
        continue;
      }
      if (component && outcome.result.reason === null && outcome.result.variations) {
        const row = await catalog.upsertOffer(
          toOfferInsert(component.id, outcome.source, outcome.result),
        );
        sourceRefBySource.set(outcome.source, row.id);
      }
    }

    // 5) Resolve each outcome for THIS line's REAL order quantity, then freeze one row
    //    each. The BOM's `quantity` is per-board; the actual order is that times the
    //    project's board count (no project → treat as 1 board), and MOQ/tier selection
    //    must run against that real qty.
    const componentId = component?.id ?? null;
    const orderQty = line.quantity * (line.boardsCount ?? 1);
    const resolved = outcomes.map((o) => resolveOutcome(o, orderQty));
    const offers = resolved.map((r) =>
      toFreezeOffer(line, componentId, r, orderQty, sourceRefBySource.get(r.source)),
    );

    // 6) Classify (see plan §5). `sourced` requires a real offer this run (priced or
    //    out_of_stock), not just a pre-existing component.
    const hasOffer = resolved.some((r) => isOfferReason(r.reason));
    if (hasOffer && component) {
      logger.info(
        { mpn: line.rawMpn, componentId: component.id, offers: offers.length },
        'line sourced',
      );
      return { status: 'sourced', componentId: component.id, offers };
    }
    // Every provider gave a terminal "no offer" — doesn't carry it, or can't price it.
    if (resolved.every((r) => r.reason === 'not_found' || r.reason === 'no_price')) {
      logger.info({ mpn: line.rawMpn }, 'line no_source (no provider can quote it)');
      return { status: 'no_source', offers };
    }
    logger.warn({ mpn: line.rawMpn, attempts: line.attempts }, 'line transient failure');
    return { status: 'transient', offers };
  };

  return { enrichLine };
};

export type EnrichmentService = ReturnType<typeof createEnrichmentService>;
