import { and, asc, count, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  bomQuoteOrgSelections,
  components,
  sourcingProjects,
  memberships,
  organizations,
  users,
} from '../../db/schema/index.js';
import {
  ELECBITS_ORG_SLUG,
  type Currency,
  type EnrichmentStatus,
  type OfferReason,
} from '../../shared/constants/constants.js';
import { findTariffDefaults, mcmaFor } from './sourcing.uplifts.js';
import type { QuoteComponentRow } from './sourcing.quotation.repository.js';
import { createUomRepository } from '../uom/uom.repository.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';
import { createMslRepository } from '../msl/msl.repository.js';
import { globalMslLevels, type QuoteMslSnapshot } from '../../db/schema/msl.js';
import { globalUoms, type QuoteUomSnapshot } from '../../db/schema/uom.js';
import {
  globalPackagings,
  type QuotePackagingSnapshot,
} from '../../db/schema/packaging.js';

/* The unit and packaging the CUSTOMER asked for. Aliased because an offer's own frozen unit is
 * a different thing entirely, and naming them apart keeps the two from being confused when a
 * later query needs both in one row. */
const requestedUom = alias(globalUoms, 'requested_uom');
const requestedPackaging = alias(globalPackagings, 'requested_packaging');
/* The CATALOGUE's level for the part on a quotable line: a prefill hint, not an answer. */
const catalogueMsl = alias(globalMslLevels, 'catalogue_msl');

/**
 * A mirror on a customer's project points at the offer it re-presents, which lives on Elecbits'
 * COPY of that project — a second row of the SAME offers table, so it needs an alias to be joined
 * alongside the offers being read. The supplier that actually quoted it needs one too.
 */
const copyOffer = alias(bomQuoteOffers, 'copy_offer');
const supplierOrg = alias(organizations, 'supplier_org');

/**
 * The catalogue snapshots for a set of writes, resolved inside the caller's transaction.
 *
 * Ids in, snapshots out — the same contract fabrication, assembly and box build use. Freezing a
 * snapshot rather than storing the id is what lets a catalogue entry be renamed or retired
 * without a quote changing what it says it was for.
 *
 * ACTIVE entries only, which is why an unknown or retired id yields no snapshot rather than an
 * error: the write still lands, carrying no unit or no packaging, which is exactly what a null
 * means everywhere else.
 */
const resolveSupplyCatalogues = async (
  tx: DbClient,
  entries: { uomId?: string; packagingId?: string | null; mslCode?: string | null }[],
): Promise<{
  uoms: Map<string, QuoteUomSnapshot>;
  packagings: Map<string, QuotePackagingSnapshot>;
  msls: Map<string, QuoteMslSnapshot>;
}> => {
  const uomIds = entries.map((e) => e.uomId).filter((id): id is string => !!id);
  const packagingIds = entries
    .map((e) => e.packagingId)
    .filter((id): id is string => !!id);
  const mslCodes = entries.map((e) => e.mslCode).filter((code): code is string => !!code);
  return {
    uoms: await createUomRepository(tx).findActiveByIds(uomIds),
    packagings: await createPackagingRepository(tx).findActiveByIds(packagingIds),
    msls: await createMslRepository(tx).findActiveByCodes(mslCodes),
  };
};

/**
 * The quantity a vendor offer is quoted for, and the one it is charged at.
 *
 * `quantity` is the vendor's bid as stated — any whole number. Above the order it quotes a full
 * reel or pack; below it, a partial supply, which the customer's grid shows as such. Omitted, it is
 * the order itself — which is all this column held before vendors could state one.
 *
 * `adjustedQty` keeps its meaning: the MOQ bump, non-null whenever an MOQ was stated, as readers
 * already expect. Every money read is `adjustedQty ?? quantity`, so both land in the line total —
 * the MOQ can only ever raise what is billed. When it does raise the bid, the offer carries the
 * same `qty_bumped_to_moq` flag the distributor rows do, so the customer is told.
 */
const quantitiesOf = (v: {
  orderQuantity: number;
  quantity?: number;
  moq?: number;
}): { quantity: number; adjustedQty: number | null; flags: 'qty_bumped_to_moq'[] } => {
  const quantity = v.quantity ?? v.orderQuantity;
  return {
    quantity,
    adjustedQty: v.moq ? Math.max(quantity, v.moq) : null,
    flags: v.moq && v.moq > quantity ? ['qty_bumped_to_moq'] : [],
  };
};

// The snapshot for one write's MSL code, or null — not stated, or not an active level.
const mslSnapshotOf = (
  msls: Map<string, QuoteMslSnapshot>,
  mslCode: string | null | undefined,
): QuoteMslSnapshot | null => (mslCode ? (msls.get(mslCode) ?? null) : null);

/**
 * Vendor-side data access for component-sourcing quotes. Everything here is scoped by BOTH the
 * project and the quoting org: the route proves the caller is an invited vendor of the project,
 * and these queries make sure that is all they can reach. A vendor never sees another vendor's
 * prices (docs/23 §9), so `quoted_by_org_id = :vendorOrgId` is on every offer read.
 *
 * The write side is bulk by design — a vendor prices a 100-line BOM in one call — so the upserts
 * take arrays and run in a single transaction rather than a loop of round trips.
 */

/** One BOM line the vendor may price, with this org's forwarding state for it. */
export interface QuotableLineRow {
  lineId: string;
  position: number;
  mpn: string | null;
  itemName: string | null;
  /* What the customer ASKED in — the vendor must quote in this unit, or say why not. */
  uomId: string | null;
  uomCode: string | null;
  uomName: string | null;
  uomSymbol: string | null;
  uomCategory: QuoteUomSnapshot['category'] | null;
  packagingId: string | null;
  packagingCode: string | null;
  packagingName: string | null;
  /*
   * The CATALOGUE's moisture level for the part (`components.msl_level_id`) — NOT the customer's
   * ask and NOT an answer. Returned so the quote form can prefill: the value comes from the
   * distributor data and barely changes, so making a vendor retype it per line is pure noise.
   * What they submit lands on their own offer as `mslCode`.
   *
   * Null when the part has no classified level, or the line never resolved to a catalogue part.
   */
  catalogueMslId: string | null;
  catalogueMslCode: string | null;
  catalogueMslName: string | null;
  manufacturer: string | null;
  // The catalogue part, as the customer's quotations read it. Null until the line resolves to one.
  component: QuoteComponentRow | null;
  description: string | null;
  designatorHint: string | null;
  quantity: number;
  boardsCount: number | null;
  enrichmentStatus: EnrichmentStatus;
  /** This org's forwarded offer for the line — null if it has not forwarded one. */
  forwardedOfferId: string | null;
  /** This org's selection row for the line, whether or not it currently forwards an offer. */
  selectionId: string | null;
  /** The selection the CUSTOMER accepted for this line, from any org. */
  acceptedOrgSelectionId: string | null;
}

/** One of the vendor org's own offers, with its author resolved for display. */
export interface VendorOfferRow {
  id: string;
  lineId: string;
  source: string;
  /**
   * For a mirrored offer, the org whose price this re-presents — the supplier elecbits found on
   * its sourcing copy. Null on anything the caller priced themselves.
   *
   * `source` cannot answer this: every offline vendor's quote arrives as 'vendor', so two of them
   * on one line are indistinguishable by it. This is the only thing that tells them apart.
   */
  sourcedFromOrgId: string | null;
  sourcedFromOrgName: string | null;
  quotedByMembershipId: string | null;
  memberName: string | null;
  currency: string | null;
  sourcedUnitCost: string | null;
  freight: string;
  insurance: string;
  inland: string;
  basicCustomsDutyPct: string;
  swsPercent: string;
  igstPercent: string;
  taxRateBps: number;
  marginBps: number;
  landedUnitCost: string | null;
  quotedUnitPrice: string | null;
  quantity: number;
  adjustedQty: number | null;
  moq: number | null;
  stock: number | null;
  leadTimeDays: number | null;
  uom: QuoteUomSnapshot | null;
  packaging: QuotePackagingSnapshot | null;
  supplierPackaging: string | null;
  msl: QuoteMslSnapshot | null;
  taxCode: string | null;
  description: string | null;
  reason: OfferReason | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One line's price as the vendor submitted it — `quantity` is resolved from the line, not here. */
export interface UpsertOfferInput {
  lineId: string;
  sourcedUnitCost: number;
  currency: Currency;
  /** Whatever the seller stated for themselves; anything omitted falls back to the tariff line
   *  and the platform defaults (sourcing.uplifts.ts). */
  freight?: number;
  insurance?: number;
  inland?: number;
  basicCustomsDutyPct?: number;
  swsPercent?: number;
  igstPercent?: number;
  taxRateBps?: number;
  /** Absent means ZERO here, not the platform default — see `statedUplifts`. */
  marginBps?: number;
  leadTimeDays?: number;
  moq?: number;
  /** The quantity quoted for; floored at the order quantity. Absent means the order. */
  quantity?: number;
  stock?: number;
  /** Catalogue ids, resolved to frozen snapshots on write — the same contract the other three
   *  services use. Null packaging means "no catalogue form", which is legitimate. */
  uomId?: string;
  packagingId?: string | null;
  /** An MSL level's code, frozen to a snapshot on write. Absent or null clears it. */
  mslCode?: string | null;
  taxCode?: string | null;
  description?: string;
}

/**
 * The seller's stated uplifts, as the pricing layer wants them — decimal strings, and absent
 * rather than `undefined` so a spread cannot blank the default underneath.
 *
 * `marginBps` is the exception: it falls back to ZERO, not to the platform's 15%. Both vendor
 * write paths go through here, and an unstated margin on a vendor's own line means they are
 * quoting at cost — exactly as it does on a box build, assembly or fabrication line. The 15%
 * belongs to the offers nobody types: the DigiKey and Mouser rows, which reach `mcmaFor` with no
 * overrides at all and so still take it.
 */
const statedUplifts = (v: UpsertOfferInput) => ({
  freight: v.freight === undefined ? undefined : String(v.freight),
  insurance: v.insurance === undefined ? undefined : String(v.insurance),
  inland: v.inland === undefined ? undefined : String(v.inland),
  basicCustomsDutyPct:
    v.basicCustomsDutyPct === undefined ? undefined : String(v.basicCustomsDutyPct),
  swsPercent: v.swsPercent === undefined ? undefined : String(v.swsPercent),
  igstPercent: v.igstPercent === undefined ? undefined : String(v.igstPercent),
  taxRateBps: v.taxRateBps,
  marginBps: v.marginBps ?? 0,
});

export const createSourcingVendorQuotesRepository = (db: DbClient) => ({
  /**
   * The distinct currencies of this vendor's offers on the project, IGNORING the lines the
   * caller is about to overwrite.
   *
   * That exclusion is what lets a vendor legitimately CHANGE currency: re-price every line in one
   * call and nothing survives to conflict with, while a partial re-price in a new currency still
   * conflicts. No special case needed for the change.
   *
   * API-sourced offers are included, which is what holds the platform vendor to the currency its
   * distributors quote in without naming it anywhere (docs/23 §16).
   */
  findOfferCurrencies: async (
    projectId: string,
    vendorOrgId: string,
    excludingLineIds: string[],
  ): Promise<string[]> => {
    const rows = await db.orm
      .selectDistinct({ currency: bomQuoteOffers.currency })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
      .innerJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
      .where(
        and(
          eq(bomLineItems.projectId, projectId),
          eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
          excludingLineIds.length > 0
            ? notInArray(bomQuoteLines.bomLineItemId, excludingLineIds)
            : undefined,
        ),
      );
    return rows.flatMap((r) => (r.currency ? [r.currency] : []));
  },

  /** Whether this org is the platform vendor. Its prices come from distributors that quote USD,
   *  so a hand-entered offer of its own must match (docs/23 §16). */
  isPlatformVendor: async (orgId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), eq(organizations.slug, ELECBITS_ORG_SLUG)))
      .limit(1);
    return rows.length > 0;
  },

  /** The project's board count — the multiplier that turns a BOM's per-board qty into the order
   *  qty a vendor prices against. Undefined when the id is not a CS project. */
  findSourcingProject: async (
    projectId: string,
  ): Promise<{ id: string; boardsCount: number } | undefined> => {
    const rows = await db.orm
      .select({ id: sourcingProjects.id, boardsCount: sourcingProjects.boardsCount })
      .from(sourcingProjects)
      .where(eq(sourcingProjects.id, projectId))
      .limit(1);
    return rows[0];
  },

  /**
   * Every line of the project, in BOM order, with this org's forwarding state. The component join
   * is a left join and `mpn` falls back to the raw BOM text: a line no provider could resolve
   * still has to be quotable by hand — that is the case vendor quoting exists for.
   */
  listQuotableLines: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<QuotableLineRow[]> =>
    db.orm
      .select({
        lineId: bomLineItems.id,
        position: bomLineItems.position,
        // `string | null`, not `string`: both sides can be null on a material line with no part
        // number. Claiming `string` here is the kind of lie that survives typecheck and fails
        // at the first `.toLowerCase()`.
        mpn: sql<string | null>`coalesce(${components.mpn}, ${bomLineItems.rawMpn})`,
        // NOT coalesced with the catalogue: `components.category` is a category, not a name,
        // and inventing that mapping here would put a guess in the vendor's grid. What the
        // customer typed, or null.
        itemName: bomLineItems.itemName,
        uomId: bomLineItems.uomId,
        uomCode: requestedUom.code,
        uomName: requestedUom.name,
        uomSymbol: requestedUom.symbol,
        uomCategory: requestedUom.category,
        packagingId: bomLineItems.packagingId,
        packagingCode: requestedPackaging.code,
        packagingName: requestedPackaging.name,
        catalogueMslId: components.mslLevelId,
        catalogueMslCode: catalogueMsl.code,
        catalogueMslName: catalogueMsl.name,
        manufacturer: sql<
          string | null
        >`coalesce(${components.manufacturer}, ${bomLineItems.manufacturerHint})`,
        // A nested object off the left join: null as a whole when the line has no catalogue part.
        component: {
          id: components.id,
          mpn: components.mpn,
          manufacturer: components.manufacturer,
          primarySource: components.primarySource,
          description: components.description,
          detailedDescription: components.detailedDescription,
          category: components.category,
          // The distributor's own category on the part, which is what the material category is
          // derived from. Catalogue data like every other field here — the buyer's own filing
          // choice lives on the LINE and is deliberately not selected.
          distributorCategoryId: components.distributorCategoryId,
          datasheetUrl: components.datasheetUrl,
          imageUrl: components.imageUrl,
          productUrl: components.productUrl,
          lifecycleStatus: components.lifecycleStatus,
          rohsStatus: components.rohsStatus,
          eccn: components.eccn,
          htsusCode: components.htsusCode,
        },
        /*
         * What the line IS, in words: what the customer wrote on their BOM first, and the
         * catalogue's description of the part it resolved to only when they wrote nothing.
         *
         * The customer's own text outranks the catalogue's because it is the requirement — the
         * part was matched to it, not the other way round — and a vendor pricing the line is
         * answering what was asked for. Same order as the accepted-lines read that feeds the
         * PO and PI, so a description cannot change wording between quoting and signing.
         */
        description: sql<
          string | null
        >`coalesce(${bomLineItems.descriptionHint}, ${components.description})`,
        designatorHint: bomLineItems.designatorHint,
        quantity: bomLineItems.quantity,
        boardsCount: sourcingProjects.boardsCount,
        enrichmentStatus: bomLineItems.enrichmentStatus,
        forwardedOfferId: bomQuoteOrgSelections.selectedOfferId,
        selectionId: bomQuoteOrgSelections.id,
        acceptedOrgSelectionId: bomQuoteLines.acceptedOrgSelectionId,
      })
      .from(bomLineItems)
      .leftJoin(components, eq(components.id, bomLineItems.componentId))
      .leftJoin(catalogueMsl, eq(catalogueMsl.id, components.mslLevelId))
      .leftJoin(sourcingProjects, eq(sourcingProjects.id, bomLineItems.projectId))
      // Left: both are optional on a line, and a retired entry must still read back.
      .leftJoin(requestedUom, eq(requestedUom.id, bomLineItems.uomId))
      .leftJoin(requestedPackaging, eq(requestedPackaging.id, bomLineItems.packagingId))
      .leftJoin(bomQuoteLines, eq(bomQuoteLines.bomLineItemId, bomLineItems.id))
      // The org predicate belongs in the ON clause, not the WHERE: as a filter it would drop
      // every line this vendor has not forwarded yet, which is most of them.
      .leftJoin(
        bomQuoteOrgSelections,
        and(
          eq(bomQuoteOrgSelections.bomLineItemId, bomLineItems.id),
          eq(bomQuoteOrgSelections.quotedByOrgId, vendorOrgId),
        ),
      )
      .where(eq(bomLineItems.projectId, projectId))
      .orderBy(asc(bomLineItems.position), asc(bomLineItems.id)),

  /** This org's own offers on the given lines, newest author info resolved. Scoped by
   *  `quotedByOrgId`, which is what keeps one vendor's prices out of another's grid. */
  listOwnOffers: async (
    lineIds: string[],
    vendorOrgId: string,
  ): Promise<VendorOfferRow[]> => {
    if (lineIds.length === 0) return [];
    return (
      db.orm
        .select({
          id: bomQuoteOffers.id,
          lineId: bomQuoteLines.bomLineItemId,
          source: bomQuoteOffers.source,
          sourcedFromOrgId: supplierOrg.id,
          sourcedFromOrgName: supplierOrg.name,
          quotedByMembershipId: bomQuoteOffers.quotedByMembershipId,
          memberName: users.fullName,
          currency: bomQuoteOffers.currency,
          // The seller's own chain. Safe to return here and only here: this read is already
          // scoped to `quotedByOrgId = :vendorOrgId`, so an org only ever sees what it priced.
          sourcedUnitCost: bomQuoteOffers.sourcedUnitCost,
          freight: bomQuoteOffers.freight,
          insurance: bomQuoteOffers.insurance,
          inland: bomQuoteOffers.inland,
          basicCustomsDutyPct: bomQuoteOffers.basicCustomsDutyPct,
          swsPercent: bomQuoteOffers.swsPercent,
          igstPercent: bomQuoteOffers.igstPercent,
          taxRateBps: bomQuoteOffers.taxRateBps,
          marginBps: bomQuoteOffers.marginBps,
          landedUnitCost: bomQuoteOffers.landedUnitCost,
          quotedUnitPrice: bomQuoteOffers.quotedUnitPrice,
          quantity: bomQuoteOffers.quantity,
          adjustedQty: bomQuoteOffers.adjustedQty,
          moq: bomQuoteOffers.moq,
          stock: bomQuoteOffers.stock,
          leadTimeDays: bomQuoteOffers.leadTimeDays,
          uom: bomQuoteOffers.uom,
          packaging: bomQuoteOffers.packaging,
          supplierPackaging: bomQuoteOffers.supplierPackaging,
          msl: bomQuoteOffers.msl,
          taxCode: bomQuoteOffers.taxCode,
          description: bomQuoteOffers.description,
          reason: bomQuoteOffers.reason,
          createdAt: bomQuoteOffers.createdAt,
          updatedAt: bomQuoteOffers.updatedAt,
        })
        .from(bomQuoteOffers)
        .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
        .leftJoin(memberships, eq(memberships.id, bomQuoteOffers.quotedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        // Two hops to name a mirror's supplier: the offer on the copy, then whoever quoted it.
        // Left joins throughout — most offers are not mirrors, and both columns stay null there.
        .leftJoin(copyOffer, eq(copyOffer.id, bomQuoteOffers.sourceQuoteOfferId))
        .leftJoin(supplierOrg, eq(supplierOrg.id, copyOffer.quotedByOrgId))
        .where(
          and(
            inArray(bomQuoteLines.bomLineItemId, lineIds),
            eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
          ),
        )
        .orderBy(asc(bomQuoteOffers.createdAt))
    );
  },

  /**
   * Write the caller's prices for N lines in one transaction, returning the offer ids written.
   *
   * The quote line is get-or-created here: a vendor may price a line enrichment has not reached,
   * or never resolved at all, and `bom_quote_offers.quote_line_id` is NOT NULL. Conflict target
   * is the partial unique index on (quote_line_id, quoted_by_membership_id) — one price per
   * member per line, so re-posting revises rather than duplicating.
   */
  upsertOwnOffers: async (ctx: {
    vendorOrgId: string;
    membershipId: string;
    customerOrgId: string;
    entries: (UpsertOfferInput & { orderQuantity: number })[];
  }): Promise<string[]> =>
    db.transaction(async (tx) => {
      const lineIds = ctx.entries.map((e) => e.lineId);

      await tx.orm
        .insert(bomQuoteLines)
        .values(lineIds.map((id) => ({ bomLineItemId: id, orgId: ctx.customerOrgId })))
        .onConflictDoNothing({ target: bomQuoteLines.bomLineItemId });

      const quoteLines = await tx.orm
        .select({ id: bomQuoteLines.id, lineId: bomQuoteLines.bomLineItemId })
        .from(bomQuoteLines)
        .where(inArray(bomQuoteLines.bomLineItemId, lineIds));
      const quoteLineIdByLine = new Map(quoteLines.map((r) => [r.lineId, r.id]));

      // Which catalogue part each line resolved to, so the offer can carry it the way a
      // distributor offer does.
      //
      // This was missing, and the asymmetry was invisible for a long time: the enrichment worker
      // STARTS from a resolved component when it creates a distributor offer, so it has the id to
      // hand, while a vendor types a price against a LINE and nothing copied the line's component
      // down. Every read that mattered went through the line and resolved the part correctly —
      // except checkout, which read it off the offer and therefore billed a vendor-won basket as
      // 'Component'. Null stays null: a line enrichment never resolved has no part to copy, and
      // pricing it is still legitimate.
      const lineComponents = await tx.orm
        .select({ id: bomLineItems.id, componentId: bomLineItems.componentId })
        .from(bomLineItems)
        // Scoped to the customer whose project is being quoted, not keyed on ids alone: a line
        // id from another org would otherwise stamp THEIR resolved part onto this offer.
        .where(
          and(
            inArray(bomLineItems.id, lineIds),
            eq(bomLineItems.orgId, ctx.customerOrgId),
          ),
        );
      const componentIdByLine = new Map(lineComponents.map((r) => [r.id, r.componentId]));

      // MCMA, on the same terms as a distributor offer (sourcing.uplifts.ts): a
      // vendor's price is a SOURCED cost like any other, and what the customer sees is it
      // landed and marked up. Resolved here, from the component ids this transaction just
      // pinned, so the rates and the id on a row always describe the same part.
      const tariffs = await findTariffDefaults(
        tx,
        [...componentIdByLine.values()].filter((id): id is string => id != null),
      );
      const { uoms, packagings, msls } = await resolveSupplyCatalogues(tx, ctx.entries);

      const inserted = await tx.orm
        .insert(bomQuoteOffers)
        .values(
          ctx.entries.map((entry) => ({
            quoteLineId: quoteLineIdByLine.get(entry.lineId) as string,
            orgId: ctx.customerOrgId,
            quotedByOrgId: ctx.vendorOrgId,
            quotedByMembershipId: ctx.membershipId,
            componentId: componentIdByLine.get(entry.lineId) ?? null,
            source: 'vendor' as const,
            reason: null, // a hand-entered price is a price; the reason codes are API outcomes
            ...quantitiesOf(entry),
            currency: entry.currency,
            sourcedUnitCost: String(entry.sourcedUnitCost),
            ...mcmaFor(
              String(entry.sourcedUnitCost),
              componentIdByLine.get(entry.lineId),
              tariffs,
              statedUplifts(entry),
            ),
            leadTimeDays: entry.leadTimeDays ?? null,
            moq: entry.moq ?? null,
            stock: entry.stock ?? null,
            uom: entry.uomId ? uoms.get(entry.uomId) : undefined,
            packaging: entry.packagingId ? packagings.get(entry.packagingId) : null,
            msl: mslSnapshotOf(msls, entry.mslCode),
            taxCode: entry.taxCode ?? null,
            description: entry.description ?? null,
          })),
        )
        .onConflictDoUpdate({
          target: [bomQuoteOffers.quoteLineId, bomQuoteOffers.quotedByMembershipId],
          targetWhere: sql`${bomQuoteOffers.quotedByMembershipId} is not null`,
          set: {
            currency: sql`excluded.currency`,
            sourcedUnitCost: sql`excluded.sourced_unit_cost`,
            quantity: sql`excluded.quantity`,
            adjustedQty: sql`excluded.adjusted_qty`,
            // Follows the bid and MOQ it was worked out from — see quantitiesOf.
            flags: sql`excluded.flags`,
            leadTimeDays: sql`excluded.lead_time_days`,
            moq: sql`excluded.moq`,
            stock: sql`excluded.stock`,
            uom: sql`excluded.uom`,
            packaging: sql`excluded.packaging`,
            msl: sql`excluded.msl`,
            taxCode: sql`excluded.tax_code`,
            description: sql`excluded.description`,
            // Re-stated on a revision: the line may have been re-sourced to a different part
            // since this vendor first priced it, and the offer should follow rather than keep
            // pointing at what the line used to be.
            componentId: sql`excluded.component_id`,
            // And so must everything derived from the price and that part. A revision that
            // updated `sourced_unit_cost` while leaving `quoted_unit_price` at the old value
            // would show the customer the previous quote and bill them for it — the stale
            // figure is the one that crosses the boundary, so it is the one that must move.
            freight: sql`excluded.freight`,
            insurance: sql`excluded.insurance`,
            inland: sql`excluded.inland`,
            basicCustomsDutyPct: sql`excluded.basic_customs_duty_pct`,
            swsPercent: sql`excluded.sws_percent`,
            igstPercent: sql`excluded.igst_percent`,
            taxRateBps: sql`excluded.tax_rate_bps`,
            marginBps: sql`excluded.margin_bps`,
            landedUnitCost: sql`excluded.landed_unit_cost`,
            quotedUnitPrice: sql`excluded.quoted_unit_price`,
            updatedAt: new Date(),
          },
        })
        .returning({ id: bomQuoteOffers.id });

      return inserted.map((r) => r.id);
    }),

  /** One offer of this org's, with the context the edit rules need: who wrote it, which line it
   *  is on, and whether the customer has accepted this org's forward for that line. */
  findOwnOffer: async (
    offerId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<
    | {
        id: string;
        lineId: string;
        quotedByMembershipId: string | null;
        orderQuantity: number;
        isAccepted: boolean;
      }
    | undefined
  > => {
    const rows = await db.orm
      .select({
        id: bomQuoteOffers.id,
        lineId: bomQuoteLines.bomLineItemId,
        quotedByMembershipId: bomQuoteOffers.quotedByMembershipId,
        /*
         * The order quantity, from the LINE. Not the offer's `quantity`: a vendor may have quoted
         * above the order, and reading that back as the order would make it the floor of the next
         * revision — so a reel quoted once could never be quoted down to the order again.
         */
        lineQuantity: bomLineItems.quantity,
        boardsCount: sourcingProjects.boardsCount,
        acceptedOrgSelectionId: bomQuoteLines.acceptedOrgSelectionId,
        mySelectionId: bomQuoteOrgSelections.id,
      })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
      .innerJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
      .innerJoin(sourcingProjects, eq(sourcingProjects.id, bomLineItems.projectId))
      .leftJoin(
        bomQuoteOrgSelections,
        and(
          eq(bomQuoteOrgSelections.bomLineItemId, bomLineItems.id),
          eq(bomQuoteOrgSelections.quotedByOrgId, vendorOrgId),
        ),
      )
      .where(
        and(
          eq(bomQuoteOffers.id, offerId),
          eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
          eq(bomLineItems.projectId, projectId),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id,
      lineId: row.lineId,
      quotedByMembershipId: row.quotedByMembershipId,
      // Per board × boards — the same `orderQuantityOf` the grid prices against.
      orderQuantity: row.lineQuantity * (row.boardsCount ?? 1),
      // Locked only when the accepted selection is THIS org's. A customer accepting a rival's
      // quote does not freeze our price — it just means ours did not win.
      isAccepted:
        row.acceptedOrgSelectionId !== null &&
        row.acceptedOrgSelectionId === row.mySelectionId,
    };
  },

  /**
   * Overwrite one offer's pricing. Scoped by org so a wrong-tenant id updates nothing.
   *
   * Re-derives the MCMA block, for the same reason the bulk upsert does: `sourced_unit_cost` is the
   * SOURCED cost and `quoted_unit_price` is what the customer sees and what checkout bills.
   * Writing one without the other leaves a revision that shows and charges the PREVIOUS quote —
   * and the stale figure is the one that crosses the boundary, so it is the one that must move.
   * If the vendor cut their price, we would keep billing the old higher one; if they raised it,
   * the margin silently absorbs the difference and can go negative.
   *
   * In a transaction so the rates are read against the `component_id` this row actually holds,
   * rather than one it might be re-pointed to in between (sourcing.uplifts.ts).
   */
  updateOffer: async (
    offerId: string,
    vendorOrgId: string,
    values: UpsertOfferInput & { orderQuantity: number },
  ): Promise<void> =>
    db.transaction(async (tx) => {
      // The part this offer is against. Read here rather than passed in: the caller identifies
      // the offer, and which component it carries is this row's own fact.
      const [row] = await tx.orm
        .select({ componentId: bomQuoteOffers.componentId })
        .from(bomQuoteOffers)
        .where(
          and(
            eq(bomQuoteOffers.id, offerId),
            eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
          ),
        )
        .limit(1);
      // No row for this (offer, vendor) pair — the update below would match nothing either, so
      // there is nothing to price and nothing to write.
      if (!row) return;

      const tariffs = await findTariffDefaults(
        tx,
        row.componentId ? [row.componentId] : [],
      );
      const { uoms, packagings, msls } = await resolveSupplyCatalogues(tx, [values]);

      await tx.orm
        .update(bomQuoteOffers)
        .set({
          currency: values.currency,
          sourcedUnitCost: String(values.sourcedUnitCost),
          ...mcmaFor(
            String(values.sourcedUnitCost),
            row.componentId,
            tariffs,
            statedUplifts(values),
          ),
          ...quantitiesOf(values),
          leadTimeDays: values.leadTimeDays ?? null,
          moq: values.moq ?? null,
          stock: values.stock ?? null,
          uom: values.uomId ? uoms.get(values.uomId) : undefined,
          packaging: values.packagingId ? packagings.get(values.packagingId) : null,
          msl: mslSnapshotOf(msls, values.mslCode),
          taxCode: values.taxCode ?? null,
          description: values.description ?? null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(bomQuoteOffers.id, offerId),
            eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
          ),
        );
    }),

  /**
   * Apply N forwarding decisions in one transaction, then recompute the org's recipient status
   * from what is left standing.
   *
   * The status is derived, never asserted by the caller: a vendor withdrawing 10 of 60 lines has
   * sent an all-null body but is still very much submitted. Counting after the write is the only
   * reading that gets that right, and it must be inside the transaction or two concurrent
   * withdrawals can each see one line remaining and neither flip.
   */
  applyForwards: async (ctx: {
    projectId: string;
    customerOrgId: string;
    vendorOrgId: string;
    membershipId: string;
    forwards: { lineId: string; offerId: string | null }[];
  }): Promise<{
    selections: { selectionId: string; lineId: string; offerId: string | null }[];
    remaining: number;
  }> =>
    db.transaction(async (tx) => {
      const selections: {
        selectionId: string;
        lineId: string;
        offerId: string | null;
      }[] = [];

      for (const forward of ctx.forwards) {
        // Sequential rather than batched: each row needs its own conflict resolution, and a
        // vendor's forward list is bounded by the BOM, so the round trips are affordable.
        const [row] = await tx.orm
          .insert(bomQuoteOrgSelections)
          .values({
            bomLineItemId: forward.lineId,
            projectId: ctx.projectId,
            orgId: ctx.customerOrgId,
            quotedByOrgId: ctx.vendorOrgId,
            selectedByMembershipId: ctx.membershipId,
            selectedOfferId: forward.offerId,
          })
          .onConflictDoUpdate({
            target: [
              bomQuoteOrgSelections.bomLineItemId,
              bomQuoteOrgSelections.quotedByOrgId,
            ],
            set: {
              selectedOfferId: forward.offerId,
              selectedByMembershipId: ctx.membershipId,
              updatedAt: new Date(),
            },
          })
          .returning({ id: bomQuoteOrgSelections.id });
        selections.push({
          selectionId: row.id,
          lineId: forward.lineId,
          offerId: forward.offerId,
        });
      }

      const [remaining] = await tx.orm
        .select({ value: count() })
        .from(bomQuoteOrgSelections)
        .where(
          and(
            eq(bomQuoteOrgSelections.projectId, ctx.projectId),
            eq(bomQuoteOrgSelections.quotedByOrgId, ctx.vendorOrgId),
            isNotNull(bomQuoteOrgSelections.selectedOfferId),
          ),
        );

      return { selections, remaining: remaining.value };
    }),
});

export type SourcingVendorQuotesRepository = ReturnType<
  typeof createSourcingVendorQuotesRepository
>;
