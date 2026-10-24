import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { alias } from 'drizzle-orm/pg-core';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  bomQuoteOrgSelections,
  components,
  materialCategories,
  materials,
  organizations,
} from '../../db/schema/index.js';

// `bom_quote_org_selections` is joined twice for different reasons — once to prove an offer was
// forwarded, once to read what the customer accepted — so the second needs its own alias.
const acceptedSelection = alias(bomQuoteOrgSelections, 'accepted_selection');
import { globalUoms, type QuoteUomSnapshot } from '../../db/schema/uom.js';
import {
  globalPackagings,
  type QuotePackagingSnapshot,
} from '../../db/schema/packaging.js';
import type {
  EnrichmentStatus,
  MaterialItemType,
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
  rawMpn: string | null;
  itemName: string | null;
  /* The REQUESTED unit and packaging, resolved from the catalogues. Flat columns, assembled
   * into objects in the DTO — a left join with no match yields an all-null object rather than
   * null, so the id is what says whether there is one. */
  uomId: string | null;
  uomCode: string | null;
  uomName: string | null;
  uomSymbol: string | null;
  uomCategory: QuoteUomSnapshot['category'] | null;
  packagingId: string | null;
  packagingCode: string | null;
  packagingName: string | null;
  manufacturerHint: string | null;
  descriptionHint: string | null;
  designatorHint: string | null;
  quantity: number;
  status: EnrichmentStatus;
  componentId: string | null;
  // The category on this line, when it carries one (see bom_line_items): chosen by hand when a
  // member is recorded against it, else the default its BOM's kind gave it.
  chosenCategoryCode: string | null;
  chosenCategoryName: string | null;
  chosenCategorySetBy: string | null;
  /**
   * This ORG's own code for the part, when the part is already in their material master.
   *
   * Matched on the MPN, which is what the buyer typed and what their master is keyed on. NOT on
   * `component_id`: that needs the line AND the material to have resolved to the same catalogue
   * part, and most material rows were created by hand with no catalogue link at all — measured,
   * it finds a strict subset and misses 194 lines on one org alone.
   *
   * Null means the org does not stock the part. Present means they do, EVEN AT ZERO STOCK: the
   * match is against the material master, never against a stock level, because the question this
   * answers is "do we already have a code for this?", not "do we have any?".
   *
   * Org-scoped on both sides, so one org's codes can never appear on another's. The vendor-side
   * quoting shape is a different schema entirely and does not carry this.
   */
  materialCode: string | null;
  /**
   * The org's own part's filing, carried raw so `materialCategoryCodeOf` can resolve it: a
   * component's family lives in `specs.category`, every other kind files under its item type.
   * Both null when the org has no part for this line.
   */
  materialSpecs: unknown;
  materialItemType: MaterialItemType | null;
  error: string | null;
}

export interface QuoteOfferRow {
  bomLineItemId: string;
  offerId: string;
  quotedByOrgId: string;
  quotedByOrgName: string;
  selectedOfferId: string | null;
  componentId: string | null;
  reason: OfferReason | null;
  currency: string | null;
  /** The QUOTED unit price. `sourced_unit_cost` — what we pay — is deliberately not read here: this
   *  row feeds the customer's quotations screen, and a field that is never selected cannot be
   *  published by a later edit that reaches for the nearest price-shaped column. */
  quotedUnitPrice: string | null;
  quantity: number;
  adjustedQty: number | null;
  stock: number | null;
  moq: number | null;
  uom: QuoteUomSnapshot | null;
  packaging: QuotePackagingSnapshot | null;
  supplierPackaging: string | null;
  taxCode: string | null;
  description: string | null;
  leadTimeDays: number | null;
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
  // The distributor's category, which `materialCategory` in the response is worked out from.
  distributorCategoryId: string | null;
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
        itemName: bomLineItems.itemName,
        uomId: bomLineItems.uomId,
        uomCode: globalUoms.code,
        uomName: globalUoms.name,
        uomSymbol: globalUoms.symbol,
        uomCategory: globalUoms.category,
        packagingId: bomLineItems.packagingId,
        packagingCode: globalPackagings.code,
        packagingName: globalPackagings.name,
        manufacturerHint: bomLineItems.manufacturerHint,
        descriptionHint: bomLineItems.descriptionHint,
        designatorHint: bomLineItems.designatorHint,
        quantity: bomLineItems.quantity,
        status: bomLineItems.enrichmentStatus,
        componentId: bomLineItems.componentId,
        chosenCategoryCode: materialCategories.code,
        chosenCategoryName: materialCategories.name,
        chosenCategorySetBy: bomLineItems.materialCategorySetByMembershipId,
        error: bomLineItems.error,
        materialCode: materials.materialCode,
        /*
         * What the org's OWN part is filed as — the top of the category ladder, above even a
         * choice made on the line, because `setLineCategory` already refuses to let a project
         * override a part that is in the master.
         *
         * Both columns, because the answer lives in different places by kind: a component
         * carries its family in `specs.category`, everything else files under its item type.
         * `materialCategoryCodeOf` is the one function that knows which to read, so the raw
         * pair is carried up and resolved there rather than half-decided in SQL.
         */
        materialSpecs: materials.specs,
        materialItemType: materials.itemType,
      })
      .from(bomLineItems)
      // Left: both are optional on a line, and a retired entry must still read back.
      .leftJoin(globalUoms, eq(globalUoms.id, bomLineItems.uomId))
      .leftJoin(globalPackagings, eq(globalPackagings.id, bomLineItems.packagingId))
      .leftJoin(
        materialCategories,
        eq(materialCategories.id, bomLineItems.materialCategoryId),
      )
      /*
       * The org's own material master, matched on the MPN **or** the catalogue part — the same
       * pair `findOrgMaterial` uses on the write side and the minting read. All three have to
       * agree or they contradict each other on screen: a part found by one and not the other
       * shows no code while minting reports it already has one.
       *
       * It carried `item_type = 'component'` until the predicate was dropped from
       * `uq_materials_org_spec_mpn` (migration 0187). Keeping it here made every MECHANICAL part
       * invisible to this read — no code on the line, and the `inventory` rung of the category
       * ladder silent — while minting, which never had the filter, skipped the line as already
       * coded. Two halves of one feature disagreeing about whether a part exists.
       *
       * Row multiplication is held off by uniqueness on both halves: `uq_materials_org_spec_mpn`
       * on the MPN, and `uq_materials_org_component` on the catalogue link.
       *
       * `lower(trim(...))` on the LINE side only. The index stores `lower(...)` with no trim, and
       * trimming the stored side too would not match the index expression and would turn this
       * into a sequential scan; a material whose stored MPN carries stray whitespace is a data
       * problem, not something to pay for on every read.
       */
      .leftJoin(
        materials,
        and(
          eq(materials.orgId, bomLineItems.orgId),
          or(
            and(
              isNotNull(bomLineItems.rawMpn),
              sql`lower(${materials.specs} ->> 'mpn') = lower(trim(${bomLineItems.rawMpn}))`,
            ),
            and(
              isNotNull(bomLineItems.componentId),
              eq(materials.componentId, bomLineItems.componentId),
            ),
          ),
        ),
      )
      .where(and(eq(bomLineItems.orgId, orgId), eq(bomLineItems.bomFileId, bomFileId)))
      .orderBy(asc(bomLineItems.position), asc(bomLineItems.id)),

  /**
   * The FORWARDED offers for the given lines — one per quoting org per line — each carrying the
   * org that stands behind it.
   *
   * Forwarded-only is the point: an offer a member entered but nobody forwarded is that org's
   * working note, and showing it would make forwarding meaningless (docs/23 §7). The inner join
   * to `bom_quote_org_selections` enforces it structurally — a draft has no selection row pointing
   * at it, so it cannot appear no matter what else is true.
   *
   * The default vendor is included on the same terms: its distributor offers are auto-forwarded
   * one per line (docs/23 §3), so the customer compares one price per vendor rather than picking
   * between DigiKey and Mouser themselves.
   */
  findOffersByLineIds: async (bomLineItemIds: string[]): Promise<QuoteOfferRow[]> => {
    if (bomLineItemIds.length === 0) return [];
    return (
      db.orm
        .select({
          bomLineItemId: bomQuoteLines.bomLineItemId,
          offerId: bomQuoteOffers.id,
          quotedByOrgId: bomQuoteOffers.quotedByOrgId,
          quotedByOrgName: organizations.name,
          selectedOfferId: acceptedSelection.selectedOfferId,
          componentId: bomQuoteOffers.componentId,
          reason: bomQuoteOffers.reason,
          currency: bomQuoteOffers.currency,
          quotedUnitPrice: bomQuoteOffers.quotedUnitPrice,
          quantity: bomQuoteOffers.quantity,
          adjustedQty: bomQuoteOffers.adjustedQty,
          stock: bomQuoteOffers.stock,
          moq: bomQuoteOffers.moq,
          uom: bomQuoteOffers.uom,
          packaging: bomQuoteOffers.packaging,
          supplierPackaging: bomQuoteOffers.supplierPackaging,
          taxCode: bomQuoteOffers.taxCode,
          description: bomQuoteOffers.description,
          leadTimeDays: bomQuoteOffers.leadTimeDays,
          flags: bomQuoteOffers.flags,
        })
        .from(bomQuoteOffers)
        .innerJoin(bomQuoteLines, eq(bomQuoteOffers.quoteLineId, bomQuoteLines.id))
        .innerJoin(organizations, eq(organizations.id, bomQuoteOffers.quotedByOrgId))
        // Forwarded-only, per (line, org): the offer must be the one its OWN org put forward.
        .innerJoin(
          bomQuoteOrgSelections,
          and(
            eq(bomQuoteOrgSelections.bomLineItemId, bomQuoteLines.bomLineItemId),
            eq(bomQuoteOrgSelections.quotedByOrgId, bomQuoteOffers.quotedByOrgId),
            eq(bomQuoteOrgSelections.selectedOfferId, bomQuoteOffers.id),
          ),
        )
        // The accepted pick is one hop further away than it used to be: the line names the
        // forwarded selection, and the selection names the offer. Left join because a line that
        // has not been accepted yet still has offers to show.
        .leftJoin(
          acceptedSelection,
          eq(acceptedSelection.id, bomQuoteLines.acceptedOrgSelectionId),
        )
        .where(inArray(bomQuoteLines.bomLineItemId, bomLineItemIds))
    );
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
        distributorCategoryId: components.distributorCategoryId,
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

  /**
   * The words for a set of category CODES — what a line filed by the org's own part shows.
   *
   * The material master stores the code and not the name, so the name has to come from the
   * category list. Org-scoped OR shared, the same visibility `findVisibleCategory` enforces on
   * the write side, so one tenant's private category can never name another's part.
   *
   * A code with no row simply has no entry, and the caller falls back to the code itself: a
   * category that has since been retired should still read as what it is rather than as a blank.
   *
   * Ordered so the ORG's own row is read last and therefore wins the map. One code should never
   * be held by two rows — `create` refuses a code a shared category already uses, and the seed
   * removes org copies of shared codes from the other side — but the two unique indexes are
   * separate (`uq_material_categories_shared_code_lower`, `…_org_code_lower`), so the database
   * does not forbid it. Picking deterministically costs an ORDER BY; relying on row order costs
   * a name that changes between reads.
   */
  findCategoryNamesByCode: async (
    orgId: string,
    codes: string[],
  ): Promise<Map<string, string>> => {
    const wanted = [...new Set(codes)];
    if (wanted.length === 0) return new Map();
    const rows = await db.orm
      .select({ code: materialCategories.code, name: materialCategories.name })
      .from(materialCategories)
      .where(
        and(
          inArray(materialCategories.code, wanted),
          or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId)),
        ),
      )
      // NULLS FIRST: the shared row is read first, so an org's own overwrites it.
      .orderBy(sql`${materialCategories.orgId} NULLS FIRST`);
    return new Map(rows.map((row) => [row.code, row.name]));
  },
});

export type QuotationRepository = ReturnType<typeof createQuotationRepository>;
