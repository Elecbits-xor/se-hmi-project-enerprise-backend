import { and, count, eq, inArray, isNotNull } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  bomQuoteOrgSelections,
  projects,
} from '../../db/schema/index.js';
import { isAutomaticPrice, type OfferSource } from '../../shared/constants/constants.js';
import { markRecipientSubmittedIfPending } from '../rfq/rfq.repository.js';
import { pickBestOffer } from './component-sourcing.best-offer.js';
import { findTariffDefaults, mcmaFor } from './component-sourcing.uplifts.js';

/**
 * Carrying a price from a copied project back to the one it was copied from.
 *
 * The platform vendor receives a customer's project, copies it, and lets its own suppliers quote
 * the copy (note 40). Those quotes are purchases — what the platform vendor pays. This is the
 * other half: each becomes the platform vendor's OWN offer on the customer's project, marked copyOffer.
 *
 *   copy's line     digikey 1.25 · mouser 1.40      (pass-through, no margin)
 *        │  mirror + MCMA
 *   origin's line   platform 1.44 · platform 1.61   (the customer's prices)
 *
 * **The markup happens here and only here.** The supplier leg is deliberately pass-through, so
 * this is the single place a margin is added; doing it on both legs would compound two of them
 * into a price nobody chose.
 */

/** Statuses that mean the ORIGIN is still waiting on somebody. `awaiting_quote` is the one
 *  that matters; the other two are there because a line could in principle be requeued. */
const ORIGIN_IN_FLIGHT = ['awaiting_quote', 'pending', 'fetching'] as const;

export interface MirrorOutcome {
  /** How many offers the origin line now carries from this copy. */
  mirrored: number;
  /** What the origin line was settled to, or undefined if it was left alone. */
  settledAs?: 'sourced' | 'no_source';
  /** Set when an accepted price stopped the mirror. Nothing was written. */
  skipped?: 'ACCEPTED_LOCKED' | 'NOT_A_COPY';
}

export const createMirrorRepository = (db: DbClient) => ({
  /**
   * Mirror one settled line of a copy onto the project it was copied from.
   *
   * Runs when the copy's line settles — not when an offer appears — because the case with **no**
   * offers still has to resolve. A line no supplier could price produces nothing to mirror, and
   * the origin must land on `no_source` rather than sit in `awaiting_quote` forever, which would
   * tell the customer somebody is still working on it.
   *
   * A no-op for any line that is not part of a copy, which is almost all of them: one indexed
   * read of `origin_line_id` and it returns.
   */
  mirrorSettledLine: async (copyLineId: string): Promise<MirrorOutcome> =>
    db.transaction(async (tx) => {
      const [copyLine] = await tx.orm
        .select({
          id: bomLineItems.id,
          originLineId: bomLineItems.originLineId,
          projectId: bomLineItems.projectId,
        })
        .from(bomLineItems)
        .where(eq(bomLineItems.id, copyLineId))
        .limit(1);
      if (!copyLine?.originLineId || !copyLine.projectId) {
        return { mirrored: 0, skipped: 'NOT_A_COPY' as const };
      }

      const [originLine] = await tx.orm
        .select({
          id: bomLineItems.id,
          projectId: bomLineItems.projectId,
          orgId: bomLineItems.orgId,
          componentId: bomLineItems.componentId,
        })
        .from(bomLineItems)
        .where(eq(bomLineItems.id, copyLine.originLineId))
        .limit(1);
      if (!originLine?.projectId) return { mirrored: 0, skipped: 'NOT_A_COPY' as const };

      // Whoever owns the copy is the vendor quoting the original. Read from the project rather
      // than assuming the platform vendor, so this does not have to change the day somebody else
      // can hold copies.
      const [copyProject] = await tx.orm
        .select({ orgId: projects.orgId })
        .from(projects)
        .where(eq(projects.id, copyLine.projectId))
        .limit(1);
      if (!copyProject) return { mirrored: 0, skipped: 'NOT_A_COPY' as const };
      const quotingOrgId = copyProject.orgId;

      /*
       * An accepted price is a commitment, so nothing below runs.
       *
       * Scoped to OUR selection: if the customer accepted a different vendor's quote, ours is a
       * losing price and still worth refreshing — the same rule the distributor leg uses.
       */
      const [accepted] = await tx.orm
        .select({ id: bomQuoteOrgSelections.id })
        .from(bomQuoteLines)
        .innerJoin(
          bomQuoteOrgSelections,
          eq(bomQuoteOrgSelections.id, bomQuoteLines.acceptedOrgSelectionId),
        )
        .where(
          and(
            eq(bomQuoteLines.bomLineItemId, originLine.id),
            eq(bomQuoteOrgSelections.quotedByOrgId, quotingOrgId),
          ),
        )
        .limit(1);
      if (accepted) return { mirrored: 0, skipped: 'ACCEPTED_LOCKED' as const };

      // What the suppliers actually quoted. Rows carrying only a `reason` (out of stock, not
      // found) are real records on the copy but there is nothing to sell on from them.
      const copyOffers = await tx.orm
        .select({
          id: bomQuoteOffers.id,
          source: bomQuoteOffers.source,
          currency: bomQuoteOffers.currency,
          quantity: bomQuoteOffers.quantity,
          adjustedQty: bomQuoteOffers.adjustedQty,
          leadTimeDays: bomQuoteOffers.leadTimeDays,
          stock: bomQuoteOffers.stock,
          moq: bomQuoteOffers.moq,
          supplierPackaging: bomQuoteOffers.supplierPackaging,
          componentId: bomQuoteOffers.componentId,
          uom: bomQuoteOffers.uom,
          packaging: bomQuoteOffers.packaging,
          taxCode: bomQuoteOffers.taxCode,
          description: bomQuoteOffers.description,
          // Pass-through on that leg, so this is what the platform vendor pays.
          quotedUnitPrice: bomQuoteOffers.quotedUnitPrice,
        })
        .from(bomQuoteOffers)
        .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
        .where(
          and(
            eq(bomQuoteLines.bomLineItemId, copyLine.id),
            isNotNull(bomQuoteOffers.quotedUnitPrice),
          ),
        );

      // The origin's quote line, created on demand: a line nobody has quoted has none.
      const [originQuoteLine] = await tx.orm
        .insert(bomQuoteLines)
        .values({ bomLineItemId: originLine.id, orgId: originLine.orgId })
        .onConflictDoUpdate({
          target: [bomQuoteLines.bomLineItemId],
          set: { updatedAt: new Date() },
        })
        .returning({ id: bomQuoteLines.id });

      const existing = await tx.orm
        .select({
          id: bomQuoteOffers.id,
          sourceQuoteOfferId: bomQuoteOffers.sourceQuoteOfferId,
        })
        .from(bomQuoteOffers)
        .where(
          and(
            eq(bomQuoteOffers.quoteLineId, originQuoteLine.id),
            isNotNull(bomQuoteOffers.sourceQuoteOfferId),
          ),
        );
      const existingBySourceOffer = new Map(
        existing.map((o) => [o.sourceQuoteOfferId as string, o.id]),
      );

      /*
       * THE MARKUP. `sourced_unit_cost` is what the platform vendor pays the supplier;
       * `mcmaFor` lands and marks it up into what the customer is quoted. The tariff is the
       * ORIGIN line's component, so duty can never belong to a different part than the one
       * being sold.
       */
      const tariffs = await findTariffDefaults(
        tx,
        originLine.componentId ? [originLine.componentId] : [],
      );

      const liveMirrorIds: string[] = [];
      for (const copyOffer of copyOffers) {
        /*
         * `source` records HOW the price was obtained, so an automatic one keeps the provider's
         * name across the mirror — that is still how it was obtained. A price a person typed
         * becomes 'offline_vendor': on the customer's project the author is nobody they can see,
         * and which of elecbits' own vendors typed it is not theirs to read.
         *
         * Either way `sourceQuoteOfferId` below points at the offer this came from, so the vendor
         * grid can name that supplier through `sourcedFromOrg`.
         *
         * Typed here rather than inline: a ternary over string literals widens to `string` inside
         * an object literal, which the insert then rejects.
         */
        const source: OfferSource = isAutomaticPrice(copyOffer.source)
          ? copyOffer.source
          : 'offline_vendor';

        const row = {
          quoteLineId: originQuoteLine.id,
          orgId: originLine.orgId,
          quotedByOrgId: quotingOrgId,
          // Nobody typed this: it was derived. Also what tells it apart from a hand-entered
          // price, which every refresh must leave alone.
          quotedByMembershipId: null,
          sourceQuoteOfferId: copyOffer.id,
          source,
          componentId: copyOffer.componentId,
          currency: copyOffer.currency,
          quantity: copyOffer.quantity,
          adjustedQty: copyOffer.adjustedQty,
          leadTimeDays: copyOffer.leadTimeDays,
          stock: copyOffer.stock,
          moq: copyOffer.moq,
          supplierPackaging: copyOffer.supplierPackaging,
          uom: copyOffer.uom,
          packaging: copyOffer.packaging,
          taxCode: copyOffer.taxCode,
          description: copyOffer.description,
          sourcedUnitCost: copyOffer.quotedUnitPrice,
          ...mcmaFor(copyOffer.quotedUnitPrice, originLine.componentId, tariffs),
        };

        const already = existingBySourceOffer.get(copyOffer.id);
        if (already) {
          // Updated in place. A forward points at a specific offer id, and recreating the row
          // would leave that pointer aiming at nothing.
          await tx.orm
            .update(bomQuoteOffers)
            .set({ ...row, updatedAt: new Date() })
            .where(eq(bomQuoteOffers.id, already));
          liveMirrorIds.push(already);
        } else {
          const [inserted] = await tx.orm
            .insert(bomQuoteOffers)
            .values(row)
            .returning({ id: bomQuoteOffers.id });
          liveMirrorIds.push(inserted.id);
        }
      }

      // Mirrors whose supplier offer no longer exists.
      const stale = existing
        .filter((o) => !liveMirrorIds.includes(o.id))
        .map((o) => o.id);
      if (stale.length > 0) {
        await tx.orm.delete(bomQuoteOffers).where(inArray(bomQuoteOffers.id, stale));
      }

      /*
       * Forward the best one automatically.
       *
       * Every mirror on this line is the same part with the same tariff, so they all carry the
       * same uplifts — ranking on what the customer pays therefore tracks what we pay, and the
       * cheapest supplier is also the cheapest quote. (`pickBestOffer` warns that per-source
       * margins would break that; there are none here.)
       */
      let settledAs: 'sourced' | 'no_source' = 'no_source';
      if (liveMirrorIds.length > 0) {
        const ranked = await tx.orm
          .select({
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
          })
          .from(bomQuoteOffers)
          .where(inArray(bomQuoteOffers.id, liveMirrorIds));

        const best = pickBestOffer(ranked);
        if (best) {
          await tx.orm
            .insert(bomQuoteOrgSelections)
            .values({
              bomLineItemId: originLine.id,
              projectId: originLine.projectId,
              orgId: originLine.orgId,
              quotedByOrgId: quotingOrgId,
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
          settledAs = 'sourced';
        }
      }

      /*
       * Resolve the origin line.
       *
       * `awaiting_quote` means "somebody else is pricing this". The moment the copy stops being
       * priced that is no longer true, so the line has to land on an answer — a price, or none.
       * Leaving it in flight would tell the customer work is still happening when it is not.
       */
      await tx.orm
        .update(bomLineItems)
        .set({
          enrichmentStatus: settledAs,
          componentId: originLine.componentId,
          updatedAt: new Date(),
        })
        .where(eq(bomLineItems.id, originLine.id));

      /*
       * Tell the customer their vendor has answered.
       *
       * Without this the platform vendor sits at `pending` on the original forever, while a
       * price it forwarded is already on the screen — the RFQ list would say "awaiting
       * quote" next to a quote. The supplier leg does the same thing when it finishes
       * (`markRecipientSubmittedIfDone`); this is that rule on the other side.
       *
       * Once no line is still in flight, like there: component sourcing prices line by line,
       * so "this vendor has quoted" only becomes true when the last one lands. The current
       * line is INCLUDED in the count, unlike the supplier leg, because it was settled above
       * inside this transaction rather than just after it.
       */
      const [stillWaiting] = await tx.orm
        .select({ remaining: count() })
        .from(bomLineItems)
        .where(
          and(
            eq(bomLineItems.projectId, originLine.projectId),
            inArray(bomLineItems.enrichmentStatus, [...ORIGIN_IN_FLIGHT]),
          ),
        );
      if (stillWaiting.remaining === 0) {
        await markRecipientSubmittedIfPending(tx, originLine.projectId, quotingOrgId);
      }

      return { mirrored: liveMirrorIds.length, settledAs };
    }),
});

export type MirrorRepository = ReturnType<typeof createMirrorRepository>;
