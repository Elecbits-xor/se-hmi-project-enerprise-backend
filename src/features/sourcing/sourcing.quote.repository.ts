import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  bomQuoteOrgSelections,
  components,
  globalMslLevels,
  materials,
  organizations,
} from '../../db/schema/index.js';
import type { QuoteUomSnapshot } from '../../db/schema/uom.js';
import type { QuotePackagingSnapshot } from '../../db/schema/packaging.js';
import { setRecipientStatusTx } from '../rfq/rfq.repository.js';
import { pickBestOffer } from './sourcing.best-offer.js';
import {
  findCountUom,
  findPartSupplyDefaults,
  passThroughMcma,
} from './sourcing.uplifts.js';
import { createPackagingRepository } from '../packaging/packaging.repository.js';

/**
 * Quote write-side data access for a BOM line's quote (`bom_quote_lines` +
 * `bom_quote_offers` + `bom_quote_org_selections`):
 *  - freeze: snapshot every per-provider outcome into the immutable quote. One
 *    offer row per provider we attempted, including out-of-stock / not-found /
 *    errored ones (price null, `reason` set), so the admin grid can render every
 *    cell and reproduce it for old projects. Each offer is credited to the DISTRIBUTOR
 *    that quoted it, and the freeze forwards one per distributor — they are ordinary
 *    vendors of the project being priced, and the customer compares them side by side.
 *  - select: record the user's manual pick. Best-price / best-lead-time aren't
 *    stored — the client derives those from the offers; only a manual choice is
 *    persisted here.
 *
 * The tables form a circular FK, but the freeze is safe in one order because we
 * don't set a winner yet: insert the line (accepted_org_selection_id null) ->
 * insert its offers -> forward one of them. Acceptance fills the line later.
 */
export type QuoteLineRow = typeof bomQuoteLines.$inferSelect;
export type QuoteOfferRow = typeof bomQuoteOffers.$inferSelect;

/**
 * What the service hands over to freeze a line's quote: pre-shaped offer rows
 * (minus `quote_line_id` and `quoted_by_org_id`, both assigned here), one per
 * provider attempted.
 */
export interface FreezeQuoteInput {
  bomLineItemId: string;
  orgId: string;
  /** The project this line belongs to, or null for a BOM no project has claimed. A forward
   *  needs one — see `freezeQuote` — but its absence is not an error. */
  projectId: string | null;
  offers: Omit<typeof bomQuoteOffers.$inferInsert, 'quoteLineId' | 'quotedByOrgId'>[];
}

/** Why one line of an accept could not be applied. */
export type AcceptSkipReason = 'OFFER_NOT_FORWARDED' | 'LINE_NOT_QUOTED' | 'LINE_LOCKED';

/**
 * Bring every RFQ recipient on a CS project back in step with what the customer has accepted.
 *
 * `syncAcceptedRecipient` in rfq.repository.ts is a one-in-one-out swap, which is right for fab:
 * a project has a single accepted quote, so accepting B means demoting A. Component sourcing
 * settles per line, so several vendors can be `accepted` at once and one drops back to
 * `submitted` only when its LAST accepted line goes (docs/23 §11). That is a set difference, not
 * a swap.
 *
 * Both sets are read from the tables after the write rather than inferred from the request — the
 * request only ever describes a delta, and the status describes the whole project. The queries
 * live here rather than in rfq.repository because they read component-sourcing tables; RFQ owns
 * only the status primitive they call.
 */
const syncAcceptedRecipients = async (tx: DbClient, projectId: string): Promise<void> => {
  const acceptedRows = await tx.orm
    .selectDistinct({ orgId: bomQuoteOrgSelections.quotedByOrgId })
    .from(bomQuoteLines)
    .innerJoin(
      bomQuoteOrgSelections,
      eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
    )
    .where(eq(bomQuoteOrgSelections.projectId, projectId));
  const accepted = new Set(acceptedRows.map((r) => r.orgId));

  // Every org still standing behind at least one forwarded line. An org that has withdrawn
  // everything is not demoted here — its own withdrawal already set it back to `pending`.
  const forwardedRows = await tx.orm
    .selectDistinct({ orgId: bomQuoteOrgSelections.quotedByOrgId })
    .from(bomQuoteOrgSelections)
    .where(
      and(
        eq(bomQuoteOrgSelections.projectId, projectId),
        isNotNull(bomQuoteOrgSelections.selectedOfferId),
      ),
    );

  for (const row of forwardedRows) {
    await setRecipientStatusTx(
      tx,
      projectId,
      row.orgId,
      accepted.has(row.orgId) ? 'accepted' : 'submitted',
    );
  }
};

export const createQuoteRepository = (db: DbClient) => ({
  /**
   * Every BOM line one vendor won on a project, in BOM order — the ONE read behind a sourcing
   * PO's currency, total and cost breakdown.
   *
   * Component sourcing has no single accepted offer, so a PO is raised against the lines whose
   * acceptance points at that vendor's forward. This replaced an aggregate that returned a sum
   * per currency: with the lines as the only source, the total and the breakdown are derived from
   * the same rows and cannot disagree, where two queries sharing joins could only agree by being
   * kept in step.
   *
   * Each line carries its own currency so the caller can REFUSE a mixed basket rather than sum
   * across currencies into a meaningless number (docs/23 §15, §17).
   *
   * The part is resolved through the offer first and the BOM line second: a vendor-quoted offer
   * did not carry a component until recently and still does not for the offers already stored.
   * The customer's own MPN comes next, and the item's NAME last — a material line may have no part
   * number, and every line has at least one of the two, so the result is never null.
   */
  findAcceptedLinesForVendor: async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<
    {
      mpn: string;
      currency: string | null;
      /** What the CUSTOMER pays per unit. Named for the side of the boundary it is on: this
       *  feeds the PO and the PI, both of which the customer signs. */
      quotedUnitPrice: string;
      /** Output GST on this line in BPS, frozen from the part's HSN heading when the offer
       *  was priced. Per line because one BOM legitimately mixes headings. */
      taxRateBps: number;
      quantity: number;
      packaging: QuotePackagingSnapshot | null;
      supplierPackaging: string | null;
      uom: QuoteUomSnapshot | null;
      taxCode: string | null;
      description: string | null;
      leadTimeDays: number | null;
      lifecycleStatus: string | null;
      rohsStatus: string | null;
      reachStatus: string | null;
      msl: string | null;
      make: string | null;
      /** The buyer's own code for this part, and the part it names — null if they have neither. */
      materialCode: string | null;
      materialId: string | null;
      /** What the buyer REQUIRED of the part, stated on the BOM line. Null means they stated no
       *  condition, which is not a condition of zero. */
      dateCodeMaxAgeMonths: number | null;
      minShelfLifeRemainingPct: number | null;
      cocRequired: boolean;
    }[]
  > => {
    const rows = await db.orm
      .select({
        /*
         * THREE-way coalesce, and the third is what keeps this non-null.
         *
         * This feeds the PO/PI line, which needs a name to print. A material line may have no
         * part number at all, so the item's own name is the last resort — and a line cannot
         * exist without at least one of the two (`isQuotableRow`), which is what makes the
         * `string` below true rather than hopeful. A PO reading "Silicone adhesive, clear" is
         * also simply better than one reading a part number nobody recognises.
         */
        mpn: sql<string>`coalesce(${components.mpn}, ${bomLineItems.rawMpn}, ${bomLineItems.itemName})`,
        currency: bomQuoteOffers.currency,
        // The QUOTED unit. This document goes to the customer and is what checkout bills, so it
        // carries the marked-up price, not `unit_price` — which is what we pay the distributor.
        quotedUnitPrice: bomQuoteOffers.quotedUnitPrice,
        // Carried so the PI states the tax the invoice will actually charge. Output GST, not
        // the import IGST — the latter is our cost to reclaim, not the customer's to pay.
        taxRateBps: bomQuoteOffers.taxRateBps,
        // The qty actually priced — the same basis the grid and the auto-forward use, so a PO
        // can never disagree with the cell the customer accepted.
        quantity: sql<number>`coalesce(${bomQuoteOffers.adjustedQty}, ${bomQuoteOffers.quantity})::int`,
        // What the buyer is committing to beyond price. Packaging is the OFFER's — the same part
        // ships on a reel from one source and cut tape from another. The statuses are the PART's,
        // from the catalogue, so they are null for a line nothing ever resolved.
        packaging: bomQuoteOffers.packaging,
        supplierPackaging: bomQuoteOffers.supplierPackaging,
        uom: bomQuoteOffers.uom,
        taxCode: bomQuoteOffers.taxCode,
        // What the line is, in words: what the customer wrote on the BOM, else the catalogue's
        // description of the part it resolved to.
        description: sql<
          string | null
        >`coalesce(${bomLineItems.descriptionHint}, ${components.description})`,
        // The seller's stated lead time on the accepted offer, in days.
        leadTimeDays: bomQuoteOffers.leadTimeDays,
        lifecycleStatus: components.lifecycleStatus,
        rohsStatus: components.rohsStatus,
        reachStatus: components.reachStatus,
        // Who makes the part: the maker the customer wrote on the BOM, else the catalogue's
        // manufacturer where the line resolved to one. The BOM wins because a match is by MPN
        // alone and can land on another maker's part. Null when neither says.
        make: sql<
          string | null
        >`coalesce(${bomLineItems.manufacturerHint}, ${components.manufacturer})`,
        /*
         * The moisture level's display NAME ('MSL 3') — the SELLER's, falling back to the
         * catalogue's.
         *
         * A PI/PO is a vendor-customer AGREEMENT, so it has to state what the seller said they
         * were supplying, the same way `packaging` beside it already does. It used to read the
         * catalogue only because the offer had nowhere to record a claim; the vendor now has both
         * a prefill hint on the line and a field on their quote, so the claim exists.
         *
         * The coalesce is not politeness: 2,679 offers predate the column and carry null, and
         * reading the offer alone would blank a value these documents show today. Once those are
         * backfilled the fallback stops firing on its own.
         *
         * Still LEFT-joined for the same reason `components` is — an unclassified part must
         * appear on the PO with its price.
         */
        msl: sql<
          string | null
        >`coalesce(${bomQuoteOffers.msl} ->> 'name', ${globalMslLevels.name})`,
        /*
         * The BUYER's own part, matched the way the quotations screen matches it — on the MPN
         * they typed, not on `component_id`. Most material rows were created by hand with no
         * catalogue link, so the link route finds a strict subset of them.
         *
         * The code is what the PO prints; the id is what anything resolving the part should
         * follow, because re-filing rewrites a code's family segment. See `poPiCostLineSchema`.
         */
        materialCode: materials.materialCode,
        materialId: materials.id,
        /*
         * The buyer's conditions on the part, from the BOM line rather than the offer: they are
         * what the customer ASKED for, not what the vendor answered. The offer's own `msl` beside
         * them is the opposite — the seller's claim about their stock.
         */
        dateCodeMaxAgeMonths: bomLineItems.dateCodeMaxAgeMonths,
        minShelfLifeRemainingPct: bomLineItems.minShelfLifeRemainingPct,
        cocRequired: bomLineItems.cocRequired,
      })
      .from(bomLineItems)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.bomLineItemId, bomLineItems.id))
      .innerJoin(
        bomQuoteOrgSelections,
        eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
      )
      .innerJoin(
        bomQuoteOffers,
        eq(bomQuoteOffers.id, bomQuoteOrgSelections.selectedOfferId),
      )
      .leftJoin(
        components,
        eq(
          components.id,
          sql`coalesce(${bomQuoteOffers.componentId}, ${bomLineItems.componentId})`,
        ),
      )
      // Chained off the LEFT join above, so a line with no catalogue part — or a part with no
      // classified level — still comes back with its price and a null `msl`.
      .leftJoin(globalMslLevels, eq(globalMslLevels.id, components.mslLevelId))
      /*
       * The buyer's own part master. Shaped to hit `uq_materials_org_spec_mpn` —
       * `lower(trim(...))` on the LINE side only, matching the index expression exactly, since
       * trimming the stored side would turn this into a sequential scan. Unique is what makes
       * this safe to add here: it cannot multiply the rows the PO is built from.
       *
       * LEFT, like its neighbours: a part the buyer does not yet recognise must still appear on
       * the PO with its price.
       */
      .leftJoin(
        materials,
        and(
          eq(materials.orgId, bomLineItems.orgId),
          isNotNull(bomLineItems.rawMpn),
          sql`lower(${materials.specs} ->> 'mpn') = lower(trim(${bomLineItems.rawMpn}))`,
        ),
      )
      .where(
        and(
          eq(bomLineItems.projectId, projectId),
          eq(bomQuoteLines.orgId, customerOrgId),
          eq(bomQuoteOrgSelections.quotedByOrgId, vendorOrgId),
        ),
      )
      .orderBy(asc(bomLineItems.position), asc(bomLineItems.id));

    return rows.map((r) => ({
      mpn: r.mpn,
      currency: r.currency,
      quotedUnitPrice: r.quotedUnitPrice ?? '0',
      taxRateBps: r.taxRateBps,
      quantity: r.quantity,
      packaging: r.packaging,
      supplierPackaging: r.supplierPackaging,
      uom: r.uom,
      taxCode: r.taxCode,
      description: r.description,
      leadTimeDays: r.leadTimeDays,
      lifecycleStatus: r.lifecycleStatus,
      rohsStatus: r.rohsStatus,
      reachStatus: r.reachStatus,
      msl: r.msl,
      make: r.make,
      materialCode: r.materialCode,
      materialId: r.materialId,
      dateCodeMaxAgeMonths: r.dateCodeMaxAgeMonths,
      minShelfLifeRemainingPct: r.minShelfLifeRemainingPct,
      cocRequired: r.cocRequired,
    }));
  },

  /**
   * Freeze (or re-freeze) the quote for one BOM line, and forward elecbits' best offer for it.
   * Idempotent: this run's own API offers are cleared first, so a retry never stacks duplicate
   * snapshots. Vendor-authored offers on the line are left alone. Returns the line id and the
   * offer ids just written.
   *
   * The forward happens inside the freeze rather than as a later step because the two must not be
   * able to disagree: an offer the customer can see that nobody forwarded, or a forward pointing
   * at an offer a re-freeze deleted, are both states the grid cannot render honestly.
   *
   * A whole no-op on a line whose forward the customer has already accepted — see the accept-lock
   * below.
   */
  freezeQuote: async (
    input: FreezeQuoteInput,
  ): Promise<{ lineId: string; offerIds: string[] }> =>
    db.transaction(async (tx) => {
      /*
       * Each offer is credited to the distributor that actually quoted it.
       *
       * These used to be attributed to the platform vendor unconditionally, which made
       * `source` and `quoted_by_org_id` disagree on every row: a DigiKey number, claimed by
       * somebody else. It was convenient while distributors were not orgs. They are now, and
       * they are the vendors of the project being priced, so the honest attribution is also
       * the one that works (note 40).
       *
       * The platform vendor still ends up quoting the customer — but as its OWN offer on the
       * original project, derived from these with margin, not by putting its name on theirs.
       *
       * The source value and the org slug are the same string by construction
       * (DISTRIBUTOR_ORG_SLUGS). The throw below is what asserts it.
       */
      const sources = [...new Set(input.offers.map((o) => o.source))];
      const distributorOrgs = await tx.orm
        .select({ id: organizations.id, slug: organizations.slug })
        .from(organizations)
        .where(inArray(organizations.slug, sources));
      const orgBySource = new Map(distributorOrgs.map((o) => [o.slug, o.id]));
      const unknown = sources.filter((s) => !orgBySource.has(s));
      if (unknown.length > 0) {
        // The column is NOT NULL, so there is no "attribute it to nobody" option — and fab
        // already refuses to quote rather than price on behalf of no one. Same posture.
        throw new Error(
          `no organization for offer source(s) ${unknown.join(', ')}; cannot attribute offers`,
        );
      }

      // Get-or-create rather than delete-and-recreate. The quote line is no longer enrichment's
      // alone: a vendor can price a line before the worker ever reaches it, and their offer hangs
      // off this row. Dropping it would cascade their quote away on a refresh they never saw.
      const [line] = await tx.orm
        .insert(bomQuoteLines)
        .values({ bomLineItemId: input.bomLineItemId, orgId: input.orgId })
        .onConflictDoUpdate({
          target: bomQuoteLines.bomLineItemId,
          set: { updatedAt: new Date() },
        })
        .returning({ id: bomQuoteLines.id });

      // Accept-lock (docs/23 §6): once the customer has accepted OUR forward for this line, the
      // price behind it is a commitment and a refresh must not touch it. Refreshing would do two
      // damaging things at once — deleting the accepted offer nulls the selection's pointer
      // (ON DELETE SET NULL), and the re-forward then aims it at whatever the distributor charges
      // today. Either way the acceptance survives while the number under it silently changes.
      //
      // Scoped to the distributors' own selections: a line the customer accepted from a
      // DIFFERENT vendor is still worth refreshing, because the losing quote is not a
      // commitment. If ANY distributor's forward was accepted the whole line is skipped —
      // the delete below clears every API offer on it, so refreshing one would destroy the
      // accepted one beside it.
      const [accepted] = await tx.orm
        .select({ id: bomQuoteOrgSelections.id })
        .from(bomQuoteLines)
        .innerJoin(
          bomQuoteOrgSelections,
          eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
        )
        .where(
          and(
            eq(bomQuoteLines.id, line.id),
            inArray(bomQuoteOrgSelections.quotedByOrgId, [...orgBySource.values()]),
          ),
        )
        .limit(1);
      if (accepted) return { lineId: line.id, offerIds: [] };

      // Re-freezing replaces THIS run's own rows only. `quoted_by_membership_id IS NULL` is what
      // identifies an API-sourced offer (nobody authored it), so a vendor's hand-entered price
      // survives every refresh — docs/23 §6.
      await tx.orm
        .delete(bomQuoteOffers)
        .where(
          and(
            eq(bomQuoteOffers.quoteLineId, line.id),
            isNull(bomQuoteOffers.quotedByMembershipId),
          ),
        );

      let offerIds: string[] = [];
      if (input.offers.length > 0) {
        /*
         * NO MCMA here. This leg is a PURCHASE: a distributor quoting the org that owns the
         * project, which is the platform vendor buying parts. What DigiKey charges is what
         * it charges, and there is nobody to add a margin for.
         *
         * The markup happens once, downstream, where the platform vendor quotes its own
         * customer from these (note 40). Marking up here as well would compound two margins
         * into a price nobody chose — and the duty would be charged on the domestic leg too.
         */
        const componentIds = input.offers
          .map((o) => o.componentId)
          .filter((id): id is string => id != null);

        /*
         * What a FETCHED line says it is supplying — the same catalogue vocabulary a vendor
         * fills in by hand, resolved automatically because a provider payload already carries
         * the facts.
         *
         *   uom         — the count unit. A distributor sells pieces.
         *   packaging   — best-effort from the provider's own variation wording. "Cut Tape (CT)"
         *                 and "Digi-Reel®" resolve; "Each" is a unit, not a packaging, and does
         *                 not, which is correct. An unresolved label leaves the snapshot null
         *                 while supplier_packaging keeps the original, so nothing is lost.
         *   taxCode     — the part's classified HSN code.
         *   description — the catalogue's description of the part.
         */
        const countUom = await findCountUom(tx);
        const parts = await findPartSupplyDefaults(tx, componentIds);
        const packagings = await createPackagingRepository(tx).findActiveByProviderLabels(
          input.offers
            .map((o) => o.supplierPackaging)
            .filter((p): p is string => typeof p === 'string'),
        );

        // `quotedByMembershipId` stays null: nobody authored these, which is also what tells an
        // API-sourced offer apart from a vendor's hand-entered price (see the partial indexes).
        const inserted = await tx.orm
          .insert(bomQuoteOffers)
          .values(
            input.offers.map((o) => ({
              ...o,
              ...passThroughMcma(o.sourcedUnitCost),
              uom: countUom,
              packaging: o.supplierPackaging
                ? (packagings.get(o.supplierPackaging) ?? null)
                : null,
              taxCode: o.componentId ? (parts.get(o.componentId)?.taxCode ?? null) : null,
              // Same source and the same freezing as `uom` above. A vendor quoting by hand can
              // state a different level on their own offer (`mslCode`); nobody authored this one,
              // so it carries what the catalogue knows.
              msl: o.componentId ? (parts.get(o.componentId)?.msl ?? null) : null,
              description: o.componentId
                ? (parts.get(o.componentId)?.description ?? null)
                : null,
              quoteLineId: line.id,
              quotedByOrgId: orgBySource.get(o.source) as string,
            })),
          )
          .returning({
            id: bomQuoteOffers.id,
            source: bomQuoteOffers.source,
            reason: bomQuoteOffers.reason,
            currency: bomQuoteOffers.currency,
            quotedUnitPrice: bomQuoteOffers.quotedUnitPrice,
            quantity: bomQuoteOffers.quantity,
            adjustedQty: bomQuoteOffers.adjustedQty,
            leadTimeDays: bomQuoteOffers.leadTimeDays,
            stock: bomQuoteOffers.stock,
            moq: bomQuoteOffers.moq,
          });
        offerIds = inserted.map((r) => r.id);

        // A forward needs a project: `bom_quote_org_selections` carries (project_id, org_id) as a
        // composite FK so the tenant can't be falsified, and a line whose project was deleted has
        // neither. Skip rather than fail — otherwise deleting a project would turn the enrichment
        // worker into a permanently failing job on rows nobody can fix (docs/23 §4).
        /*
         * One forward per distributor, not one per line.
         *
         * The unique key is (line, quoting org), so each distributor gets its own forward and
         * the customer sees DigiKey beside Mouser rather than a single winner we chose for
         * them. Picking one across both would have discarded a real quote.
         *
         * `pickBestOffer` still runs, but WITHIN a distributor: a provider can return several
         * packaging variations for one part, and only one of them can be forwarded.
         */
        if (input.projectId) {
          const byOrg = new Map<string, typeof inserted>();
          for (const offer of inserted) {
            const orgId = orgBySource.get(offer.source) as string;
            const bucket = byOrg.get(orgId);
            if (bucket) bucket.push(offer);
            else byOrg.set(orgId, [offer]);
          }
          for (const [quotedByOrgId, offers] of byOrg) {
            const best = pickBestOffer(offers);
            if (!best) continue;
            await tx.orm
              .insert(bomQuoteOrgSelections)
              .values({
                bomLineItemId: input.bomLineItemId,
                projectId: input.projectId,
                orgId: input.orgId,
                quotedByOrgId,
                selectedByMembershipId: null, // automated forward, not a person
                selectedOfferId: best.id,
              })
              .onConflictDoUpdate({
                target: [
                  bomQuoteOrgSelections.bomLineItemId,
                  bomQuoteOrgSelections.quotedByOrgId,
                ],
                set: { selectedOfferId: best.id, updatedAt: new Date() },
              });
          }
        }
      }

      /*
       * The recipient status is NOT touched here. It is derived from these offers plus the
       * queue, and this transaction cannot see the rest of the batch — the worker claims up to
       * 20 lines at once and processes them concurrently, so a sibling is usually still
       * `fetching` when this runs. `promoteSettledRecipients`, swept by the worker, owns it.
       */

      return { lineId: line.id, offerIds };
    }),

  /** The project a line belongs to, if the line is the caller's. Undefined for a wrong-tenant id
   *  or a line whose project was deleted — the caller turns either into a 404. */
  findLineProject: async (
    orgId: string,
    bomLineItemId: string,
  ): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ projectId: bomLineItems.projectId })
      .from(bomLineItems)
      .where(and(eq(bomLineItems.id, bomLineItemId), eq(bomLineItems.orgId, orgId)))
      .limit(1);
    return rows[0]?.projectId ?? undefined;
  },

  /**
   * What each vendor's ACCEPTED lines on a project come to — the roll-up the customer reads before
   * raising any PO, and the figure each PO and checkout will carry.
   *
   * Grouped by (vendor, currency) rather than vendor alone: §16 holds a vendor to one currency, but
   * this is a READ and must describe what is actually there rather than assume the rule held. A
   * vendor appearing with two currencies is visible instead of silently summed.
   */
  listAcceptedVendorTotals: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<
    {
      vendorOrgId: string;
      vendorName: string;
      currency: string;
      /** Pre-tax: the quoted lines summed. */
      subtotal: string;
      /** IGST, at each line's OWN rate — a BOM mixes tariff headings. */
      taxAmount: string;
      /** What the customer actually pays: `subtotal + taxAmount`. */
      total: string;
      lineCount: number;
    }[]
  > => {
    const rows = await db.orm
      .select({
        vendorOrgId: bomQuoteOrgSelections.quotedByOrgId,
        vendorName: organizations.name,
        currency: bomQuoteOffers.currency,
        // Summed over the QUOTED unit, so this roll-up equals what the PO states and what
        // checkout charges. Summing `unit_price` would quote the customer our own cost.
        //
        // Each line's amount is rounded to the cent BEFORE it is summed or taxed, which is the
        // order checkout rounds in — it converts a line to minor units first, then taxes that
        // figure. Summing unrounded and taxing the sum puts this roll-up a few cents away from
        // the invoice, and this is the number the customer reads before raising the PO.
        amount: sql<string>`sum(round(${bomQuoteOffers.quotedUnitPrice} * coalesce(${bomQuoteOffers.adjustedQty}, ${bomQuoteOffers.quantity}), 2))`,
        // IGST at EACH LINE's own rate. One rate on the grand total could not state what is
        // owed on a BOM that spans tariff headings.
        tax: sql<string>`sum(round(round(${bomQuoteOffers.quotedUnitPrice} * coalesce(${bomQuoteOffers.adjustedQty}, ${bomQuoteOffers.quantity}), 2) * ${bomQuoteOffers.taxRateBps} / 10000, 2))`,
        lineCount: count(),
      })
      .from(bomLineItems)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.bomLineItemId, bomLineItems.id))
      .innerJoin(
        bomQuoteOrgSelections,
        eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
      )
      .innerJoin(
        bomQuoteOffers,
        eq(bomQuoteOffers.id, bomQuoteOrgSelections.selectedOfferId),
      )
      .innerJoin(organizations, eq(organizations.id, bomQuoteOrgSelections.quotedByOrgId))
      .where(
        and(
          eq(bomLineItems.projectId, projectId),
          eq(bomQuoteLines.orgId, customerOrgId),
        ),
      )
      .groupBy(
        bomQuoteOrgSelections.quotedByOrgId,
        organizations.name,
        bomQuoteOffers.currency,
      )
      .orderBy(asc(organizations.name));

    return rows.map((r) => {
      const subtotal = Number(r.amount);
      const taxAmount = Number(r.tax);
      return {
        vendorOrgId: r.vendorOrgId,
        vendorName: r.vendorName,
        currency: r.currency ?? '',
        subtotal: subtotal.toFixed(2),
        taxAmount: taxAmount.toFixed(2),
        total: (subtotal + taxAmount).toFixed(2),
        lineCount: r.lineCount,
      };
    });
  },

  /**
   * Accept (or clear, with `offerId: null`) forwarded quotes for N lines, in one transaction, then
   * bring the project's RFQ recipient statuses back in step.
   *
   * The acceptance is a LOOKUP, never a write to `bom_quote_org_selections`. An earlier version
   * get-or-created the selection and repointed it at whatever the customer picked, which meant the
   * customer silently rewrote what a vendor had committed to — and let them accept an offer nobody
   * forwarded. Now an acceptance can only ever name a selection that already exists, which is the
   * database enforcing docs/23 §7 rather than a service check that can be forgotten.
   *
   * All lines apply together because a partly-applied accept can leave a project split across two
   * vendors — a state v1 has no PO, order or checkout for.
   */
  applyAcceptances: async (ctx: {
    orgId: string;
    projectId: string;
    selections: { lineId: string; offerId: string | null }[];
    /** Vendors holding a live agreement — their baskets are committed, so no line may move into
     *  or out of them. Every other vendor's lines stay editable (docs/23 §10). */
    lockedVendorOrgIds: string[];
  }): Promise<{
    applied: { lineId: string; selectionId: string | null }[];
    skipped: { lineId: string; reason: AcceptSkipReason }[];
  }> =>
    db.transaction(async (tx) => {
      const applied: { lineId: string; selectionId: string | null }[] = [];
      const skipped: { lineId: string; reason: AcceptSkipReason }[] = [];

      const locked = new Set(ctx.lockedVendorOrgIds);

      // Which vendor currently holds each line, so a line LEAVING a committed basket is refused
      // as well as one joining it. Read once for the whole batch rather than per line.
      const held = new Map<string, string>();
      if (locked.size > 0) {
        const rows = await tx.orm
          .select({
            lineId: bomQuoteLines.bomLineItemId,
            vendorOrgId: bomQuoteOrgSelections.quotedByOrgId,
          })
          .from(bomQuoteLines)
          .innerJoin(
            bomQuoteOrgSelections,
            eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
          )
          .where(
            and(
              eq(bomQuoteLines.orgId, ctx.orgId),
              inArray(
                bomQuoteLines.bomLineItemId,
                ctx.selections.map((sel) => sel.lineId),
              ),
            ),
          );
        for (const row of rows) held.set(row.lineId, row.vendorOrgId);
      }

      for (const selection of ctx.selections) {
        let selectionId: string | null = null;

        // Leaving a committed basket: changing or clearing a line this vendor already holds would
        // move a total they have signed a PI against.
        const current = held.get(selection.lineId);
        if (current && locked.has(current)) {
          skipped.push({ lineId: selection.lineId, reason: 'LINE_LOCKED' });
          continue;
        }

        if (selection.offerId) {
          // The offer must be the one its own org forwarded for this line, and it must be priced.
          // A forwarded offer is priced by construction, but asserting it here means a bad row can
          // never become a commitment.
          const [forwarded] = await tx.orm
            .select({
              id: bomQuoteOrgSelections.id,
              quotedByOrgId: bomQuoteOrgSelections.quotedByOrgId,
            })
            .from(bomQuoteOrgSelections)
            .innerJoin(
              bomQuoteOffers,
              eq(bomQuoteOffers.id, bomQuoteOrgSelections.selectedOfferId),
            )
            .where(
              and(
                eq(bomQuoteOrgSelections.bomLineItemId, selection.lineId),
                eq(bomQuoteOrgSelections.selectedOfferId, selection.offerId),
                eq(bomQuoteOrgSelections.orgId, ctx.orgId),
                isNull(bomQuoteOffers.reason),
              ),
            )
            .limit(1);
          if (!forwarded) {
            skipped.push({ lineId: selection.lineId, reason: 'OFFER_NOT_FORWARDED' });
            continue;
          }
          // Joining a committed basket: adding to a vendor whose order is already live means
          // amending a signed document. Finish or cancel that agreement first.
          if (locked.has(forwarded.quotedByOrgId)) {
            skipped.push({ lineId: selection.lineId, reason: 'LINE_LOCKED' });
            continue;
          }
          selectionId = forwarded.id;
        }

        const rows = await tx.orm
          .update(bomQuoteLines)
          .set({ acceptedOrgSelectionId: selectionId, updatedAt: new Date() })
          .where(
            and(
              eq(bomQuoteLines.bomLineItemId, selection.lineId),
              eq(bomQuoteLines.orgId, ctx.orgId),
            ),
          )
          .returning({ id: bomQuoteLines.id });
        if (!rows[0]) {
          // No quote line: nothing has ever been frozen or quoted for it.
          skipped.push({ lineId: selection.lineId, reason: 'LINE_NOT_QUOTED' });
          continue;
        }
        applied.push({ lineId: selection.lineId, selectionId });
      }

      if (applied.length > 0) await syncAcceptedRecipients(tx, ctx.projectId);
      return { applied, skipped };
    }),
});

export type QuoteRepository = ReturnType<typeof createQuoteRepository>;
