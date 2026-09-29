import { and, asc, count, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  bomQuoteOrgSelections,
  components,
  csProjects,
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
import { findTariffDefaults, mcmaFor } from './component-sourcing.uplifts.js';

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
  mpn: string;
  manufacturer: string | null;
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
  quotedByMembershipId: string | null;
  memberName: string | null;
  currency: string | null;
  unitPrice: string | null;
  quantity: number;
  adjustedQty: number | null;
  moq: number | null;
  stock: number | null;
  leadTimeDays: number | null;
  packaging: string | null;
  reason: OfferReason | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One line's price as the vendor submitted it — `quantity` is resolved from the line, not here. */
export interface UpsertOfferInput {
  lineId: string;
  unitPrice: number;
  currency: Currency;
  leadTimeDays?: number;
  moq?: number;
  stock?: number;
  packaging?: string;
}

export const createCsVendorQuotesRepository = (db: DbClient) => ({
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
  findCsProject: async (
    projectId: string,
  ): Promise<{ id: string; boardsCount: number } | undefined> => {
    const rows = await db.orm
      .select({ id: csProjects.id, boardsCount: csProjects.boardsCount })
      .from(csProjects)
      .where(eq(csProjects.id, projectId))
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
        mpn: sql<string>`coalesce(${components.mpn}, ${bomLineItems.rawMpn})`,
        manufacturer: sql<
          string | null
        >`coalesce(${components.manufacturer}, ${bomLineItems.manufacturerHint})`,
        description: sql<
          string | null
        >`coalesce(${components.description}, ${bomLineItems.descriptionHint})`,
        designatorHint: bomLineItems.designatorHint,
        quantity: bomLineItems.quantity,
        boardsCount: csProjects.boardsCount,
        enrichmentStatus: bomLineItems.enrichmentStatus,
        forwardedOfferId: bomQuoteOrgSelections.selectedOfferId,
        selectionId: bomQuoteOrgSelections.id,
        acceptedOrgSelectionId: bomQuoteLines.acceptedOrgSelectionId,
      })
      .from(bomLineItems)
      .leftJoin(components, eq(components.id, bomLineItems.componentId))
      .leftJoin(csProjects, eq(csProjects.id, bomLineItems.projectId))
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
    return db.orm
      .select({
        id: bomQuoteOffers.id,
        lineId: bomQuoteLines.bomLineItemId,
        source: bomQuoteOffers.source,
        quotedByMembershipId: bomQuoteOffers.quotedByMembershipId,
        memberName: users.fullName,
        currency: bomQuoteOffers.currency,
        unitPrice: bomQuoteOffers.unitPrice,
        quantity: bomQuoteOffers.quantity,
        adjustedQty: bomQuoteOffers.adjustedQty,
        moq: bomQuoteOffers.moq,
        stock: bomQuoteOffers.stock,
        leadTimeDays: bomQuoteOffers.leadTimeDays,
        packaging: bomQuoteOffers.packaging,
        reason: bomQuoteOffers.reason,
        createdAt: bomQuoteOffers.createdAt,
        updatedAt: bomQuoteOffers.updatedAt,
      })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
      .leftJoin(memberships, eq(memberships.id, bomQuoteOffers.quotedByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          inArray(bomQuoteLines.bomLineItemId, lineIds),
          eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
        ),
      )
      .orderBy(asc(bomQuoteOffers.createdAt));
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

      // MCMA, on the same terms as a distributor offer (component-sourcing.uplifts.ts): a
      // vendor's price is a SOURCED cost like any other, and what the customer sees is it
      // landed and marked up. Resolved here, from the component ids this transaction just
      // pinned, so the rates and the id on a row always describe the same part.
      const tariffs = await findTariffDefaults(
        tx,
        [...componentIdByLine.values()].filter((id): id is string => id != null),
      );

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
            quantity: entry.orderQuantity,
            adjustedQty: entry.moq ? Math.max(entry.orderQuantity, entry.moq) : null,
            currency: entry.currency,
            unitPrice: String(entry.unitPrice),
            ...mcmaFor(
              String(entry.unitPrice),
              componentIdByLine.get(entry.lineId),
              tariffs,
            ),
            leadTimeDays: entry.leadTimeDays ?? null,
            moq: entry.moq ?? null,
            stock: entry.stock ?? null,
            packaging: entry.packaging ?? null,
            flags: [],
          })),
        )
        .onConflictDoUpdate({
          target: [bomQuoteOffers.quoteLineId, bomQuoteOffers.quotedByMembershipId],
          targetWhere: sql`${bomQuoteOffers.quotedByMembershipId} is not null`,
          set: {
            currency: sql`excluded.currency`,
            unitPrice: sql`excluded.unit_price`,
            quantity: sql`excluded.quantity`,
            adjustedQty: sql`excluded.adjusted_qty`,
            leadTimeDays: sql`excluded.lead_time_days`,
            moq: sql`excluded.moq`,
            stock: sql`excluded.stock`,
            packaging: sql`excluded.packaging`,
            // Re-stated on a revision: the line may have been re-sourced to a different part
            // since this vendor first priced it, and the offer should follow rather than keep
            // pointing at what the line used to be.
            componentId: sql`excluded.component_id`,
            // And so must everything derived from the price and that part. A revision that
            // updated `unit_price` while leaving `quoted_unit_price` at the old row's value
            // would show the customer the previous quote and bill them for it — the stale
            // figure is the one that crosses the boundary, so it is the one that must move.
            freight: sql`excluded.freight`,
            insurance: sql`excluded.insurance`,
            inland: sql`excluded.inland`,
            basicCustomsDutyPct: sql`excluded.basic_customs_duty_pct`,
            swsPercent: sql`excluded.sws_percent`,
            igstPercent: sql`excluded.igst_percent`,
            marginBps: sql`excluded.margin_bps`,
            landedUnitPrice: sql`excluded.landed_unit_price`,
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
        quantity: bomQuoteOffers.quantity,
        acceptedOrgSelectionId: bomQuoteLines.acceptedOrgSelectionId,
        mySelectionId: bomQuoteOrgSelections.id,
      })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
      .innerJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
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
      orderQuantity: row.quantity,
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
   * Re-derives the MCMA block, for the same reason the bulk upsert does: `unit_price` is the
   * SOURCED cost and `quoted_unit_price` is what the customer sees and what checkout bills.
   * Writing one without the other leaves a revision that shows and charges the PREVIOUS quote —
   * and the stale figure is the one that crosses the boundary, so it is the one that must move.
   * If the vendor cut their price, we would keep billing the old higher one; if they raised it,
   * the margin silently absorbs the difference and can go negative.
   *
   * In a transaction so the rates are read against the `component_id` this row actually holds,
   * rather than one it might be re-pointed to in between (component-sourcing.uplifts.ts).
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

      await tx.orm
        .update(bomQuoteOffers)
        .set({
          currency: values.currency,
          unitPrice: String(values.unitPrice),
          ...mcmaFor(String(values.unitPrice), row.componentId, tariffs),
          quantity: values.orderQuantity,
          adjustedQty: values.moq ? Math.max(values.orderQuantity, values.moq) : null,
          leadTimeDays: values.leadTimeDays ?? null,
          moq: values.moq ?? null,
          stock: values.stock ?? null,
          packaging: values.packaging ?? null,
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

export type CsVendorQuotesRepository = ReturnType<typeof createCsVendorQuotesRepository>;
