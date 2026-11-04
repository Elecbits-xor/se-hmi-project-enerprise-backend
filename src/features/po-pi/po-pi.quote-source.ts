import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import { createAssemblyQuotesRepository } from '../assembly/assembly.quotes.repository.js';
import { createBoxBuildQuotesRepository } from '../boxbuild/boxbuild.quotes.repository.js';
import { createBoxBuildReviewsRepository } from '../boxbuild/boxbuild.reviews.repository.js';
import { createQuoteRepository as createSourcingQuoteRepository } from '../sourcing/sourcing.quote.repository.js';
import { createFabQuoteRepository } from '../fab/fab.quote.repository.js';
import type { AcceptedQuoteView, PoPiCostLine } from './po-pi.schema.js';

// Money to two places, the way every figure on the documents is rounded.
const round2 = (n: number): number => Number(n.toFixed(2));

/*
 * A row with every part-only field empty — the start of an assembly, fabrication or box build
 * line, none of which is a catalogue part. Spread first, then the kind's own figures, so a kind
 * that does know one of these overrides it rather than the null winning.
 */
const SERVICE_LINE_DEFAULTS = {
  // No kind but component sourcing records a lead time per line.
  leadTimeDays: null,
  make: null,
  msl: null,
  lifecycleStatus: null,
  rohsStatus: null,
  reachStatus: null,
  /*
   * And no buyer's part code either. A fabrication, assembly or box build line is a service the
   * vendor performs, not a part the buyer carries, so there is nothing in their part master for
   * it to name — the board that comes out the far end is a different thing from the line that
   * bought it, and gets its own code when it is received.
   */
  materialCode: null,
  materialId: null,
  // Only box build groups its rows; the other three print a flat list.
  costGroup: null,
  // And no buyer conditions: those are stated per BOM line, and these three kinds have no BOM.
  // `cocRequired` is false rather than null because the question is binary — nobody demanded a
  // certificate — while a null month count means no limit was stated, not a limit of zero.
  dateCodeMaxAgeMonths: null,
  minShelfLifeRemainingPct: null,
  cocRequired: false,
} as const;

/**
 * Resolving a project's ACCEPTED offer is the one kind-specific thing the PO/PI flow needs, so it
 * lives behind a registry — the same seam as `buildProjectSources` / `buildProjectDetailFetchers`
 * — instead of an `if (kind === …)` in the service.
 *
 * `RESOLVER_FACTORIES` is a TOTAL mapped type over `ProjectType`: adding a project kind fails to
 * compile until it is listed here. A kind maps to `null` when the PO/PI flow cannot serve it, so
 * **membership with a non-null resolver IS the set of kinds the flow supports** — the service reads
 * that, never a hardcoded kind check. Every kind resolves today; the `null` case remains for the
 * next kind added, which compiles only once it has been considered.
 */

/**
 * How a project kind answers the two questions the PO/PI flow asks about acceptance.
 *
 * It used to be one function returning "the" accepted quote, which callers then filtered by
 * vendor. That only holds while a project has a single acceptance. Component sourcing accepts per
 * BOM line, so a project can have several accepted vendors at once and "the" accepted quote does
 * not exist — the vendor has to be an INPUT, not something discovered from the answer
 * (docs/23 §14).
 */
export interface AcceptedQuoteResolver {
  /** This vendor's accepted quote on the project, or null if it holds none.
   *
   *  One method, because the caller always names the vendor — so "does this vendor hold an
   *  accepted quote" and "what is it" are the same question and the same query. */
  forVendor: (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ) => Promise<AcceptedQuoteView | null>;

  /**
   * A kind-specific precondition on the vendor COMMITTING — reading its agreement, accepting the
   * PO, issuing the PI. Throws to refuse; resolves to allow.
   *
   * Optional on purpose: a kind that has nothing extra to say omits it, so its behaviour is
   * unchanged by construction rather than by remembering to pass a no-op. Box build is the only
   * kind with one today (the vendor must have approved every requirement section), and this hook
   * is what keeps that rule out of the kind-agnostic service — the same seam `forVendor` uses.
   */
  assertVendorMayCommit?: (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ) => Promise<void>;
}

/*
 * There is no shared "just pass the offer through" helper any more, and that is deliberate.
 *
 * `singleAcceptance` used to build the view for fabrication and assembly by echoing the stored
 * `costBreakdown` straight onto the agreement. That was safe only while a breakdown held nothing
 * but quoted figures. Under MCMA every kind's lines carry the seller's cost, its markup and —
 * for fabrication — its duty rates, and the agreement is read by BOTH sides. Echoing the stored
 * line put the seller's cost in front of the buyer.
 *
 * So each kind now maps its own rows, into the same five fields, and the mapping is written out
 * where a reviewer can see which figure is being published. A helper that made passing the whole
 * row through the easy default is exactly what let the leak in.
 */

/** `pcb_assembly` -> `Pcb Assembly`. Only for the label of a group quoted with no breakdown;
 *  the published `costGroup` stays raw. */
const titleCase = (lineKind: string): string =>
  lineKind
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

const RESOLVER_FACTORIES: {
  [T in ProjectType]: ((db: DbClient) => AcceptedQuoteResolver) | null;
} = {
  component_sourcing: (db) => {
    const repo = createSourcingQuoteRepository(db);
    return {
      forVendor: async (orgId, projectId, vendorOrgId) => {
        // ONE read: the lines this vendor won. The currency, the total and the breakdown are all
        // derived from these rows, so none of them can disagree with another.
        const lines = await repo.findAcceptedLinesForVendor(
          orgId,
          projectId,
          vendorOrgId,
        );
        if (lines.length === 0) return null; // nothing accepted from this vendor

        // One vendor quotes a project in ONE currency (docs/23 §16), so a basket that mixes them
        // is REFUSED rather than summed or converted. A PO is a signed commitment: a total added
        // across currencies is a meaningless number, and a converted one bills on a rate nobody
        // agreed to. Normalised first, so 'usd' and 'USD' are not mistaken for two currencies.
        //
        // Should be unreachable — the vendor quote path holds a vendor to one currency — but
        // enrichment writes distributor offers WITHOUT passing that guard, so it is enforced here
        // rather than assumed.
        const currencies = [
          ...new Set(lines.map((l) => l.currency?.trim().toUpperCase() ?? null)),
        ];
        if (currencies.length > 1 || currencies[0] === null) {
          throw createError(
            409,
            currencies.includes(null)
              ? 'This vendor has an accepted line with no currency; a PO is raised in one'
              : 'This vendor quoted the project in more than one currency; a PO is raised in one',
            {
              code: 'QUOTE_CURRENCY_MIXED',
              details: { vendorOrgId, currencies },
            },
          );
        }
        const [currency] = currencies as [string];

        /*
         * Subtotal and IGST, both accumulated PER LINE — and rounded in exactly the order
         * checkout rounds in, because the two have to agree to the paisa.
         *
         * Checkout converts and rounds each line's amount to minor units FIRST, then taxes that
         * rounded figure (`sourcing.checkout.ts`). Summing the unrounded amounts and
         * taxing the sum gives a different answer — it was three cents adrift on a 66-line
         * project — and the customer signs this document before they see that invoice.
         *
         * The tax is per line rather than one rate on the total because a BOM legitimately spans
         * tariff headings: there is no single rate that could state what is owed.
         *
         * This block reported `subtotal === total` until component sourcing gained a tax pass,
         * on the then-true grounds that checkout snapshotted a zero rate. Leaving it that way
         * would have had the customer agree to one figure and be invoiced a larger one.
         */
        // Each line's amount once, so the row printed and the subtotal summed are the same figure.
        const amounts = lines.map((l) => round2(l.quantity * Number(l.quotedUnitPrice)));

        let subtotal = 0;
        let taxAmount = 0;
        lines.forEach((l, index) => {
          subtotal += amounts[index];
          taxAmount += round2((amounts[index] * l.taxRateBps) / 10_000);
        });
        subtotal = round2(subtotal);
        taxAmount = round2(taxAmount);
        const total = round2(subtotal + taxAmount);

        // The accepted lines themselves, in BOM order. This used to be null on the reasoning
        // that fabrication's cost parameters mean nothing for a per-line basket — true, but it
        // left a PO for a sourcing project as a single number with nothing behind it, when a
        // basket is the one kind whose breakdown is exactly its lines.
        //
        // The same five fields box build and assembly return, so those three kinds share one
        // table: `quantity × unitCost` is the line's amount in all of them. (Fabrication still
        // returns its keyed cost object — the client handles both.)
        const costBreakdown: PoPiCostLine[] = lines.map((l, index) => ({
          label: l.mpn,
          quantity: l.quantity,
          unitCost: Number(l.quotedUnitPrice),
          amount: amounts[index],
          amortization: false,
          // The unit, how it ships and its tax heading are the OFFER's — the same part ships on a
          // reel from one source and cut tape from another, and is sold by the kg from a third.
          uom: l.uom,
          packaging: l.packaging,
          taxCode: l.taxCode,
          description: l.description,
          leadTimeDays: l.leadTimeDays,
          // What a buyer checks before signing for a part: who makes it, whether it can legally
          // and sensibly be built into a product, and how it has to be handled once it arrives —
          // the level decides whether it is baked before the bag is opened.
          make: l.make,
          msl: l.msl,
          lifecycleStatus: l.lifecycleStatus,
          rohsStatus: l.rohsStatus,
          reachStatus: l.reachStatus,
          // The buyer's own code for the part, frozen here with everything else so the paper
          // keeps saying what it said; and the part's id beside it, because re-filing rewrites a
          // code's family and anything resolving the part has to follow something that does not
          // move. Null where the buyer has no part for this line yet.
          costGroup: null,
          materialCode: l.materialCode,
          materialId: l.materialId,
          // What the buyer required of the part, as against `msl` above which is what the seller
          // claims about it.
          dateCodeMaxAgeMonths: l.dateCodeMaxAgeMonths,
          minShelfLifeRemainingPct: l.minShelfLifeRemainingPct,
          cocRequired: l.cocRequired,
        }));

        return {
          // Always null here, by design. `offerId` identifies THE accepted offer, which only
          // exists for the single-acceptance kinds: fabrication, assembly and box build each accept
          // one offer row, so the quote IS that offer. Component sourcing accepts per BOM line —
          // this vendor's quote is several offer rows, one per line it won — so there is no single
          // id to return, and any one we picked would misrepresent the rest.
          offerId: null,
          vendorOrgId,
          currency,
          subtotalAmount: subtotal,
          totalAmount: total,
          costBreakdown,
        };
      },
    };
  },
  /*
   * An assembly line carries the vendor's `sourcedUnitCost` and its `marginBps`, and the
   * agreement is read by BOTH sides — so the rows are rebuilt from the QUOTED figures only,
   * in the five fields the other kinds also return. Echoing the stored line would put the
   * seller's cost in front of the buyer (note 62 §4).
   */
  pcb_assembly: (db) => {
    const repo = createAssemblyQuotesRepository(db);
    const forOffer = (offer: Awaited<ReturnType<typeof repo.findAcceptedOffer>>) => {
      if (!offer) return null;
      return {
        offerId: offer.id,
        vendorOrgId: offer.quotedByOrgId,
        currency: offer.currency,
        subtotalAmount: Number(offer.subtotalAmount),
        totalAmount: Number(offer.totalAmount),
        costBreakdown: offer.costBreakdown.map(
          (l): PoPiCostLine => ({
            ...SERVICE_LINE_DEFAULTS,
            label: l.label,
            quantity: l.quantity,
            // The QUOTED unit price: a PO is raised on what the customer was charged, never on
            // the seller's cost.
            unitCost: Number(l.quotedUnitPrice),
            amount: round2(l.quantity * Number(l.quotedUnitPrice)),
            amortization: l.amortization,
            uom: l.uom,
            packaging: l.packaging,
            taxCode: l.taxCode ?? null,
            description: l.description ?? null,
          }),
        ),
      };
    };

    return {
      forVendor: async (orgId, projectId, vendorOrgId) => {
        const offer = await repo.findAcceptedOffer(orgId, projectId);
        // Only if it is still THIS vendor's. A terminal agreement can outlive its acceptance
        // (the customer moved to another vendor), so returning "whatever is accepted now" would
        // render vendor A's rejected agreement with vendor B's price.
        return offer && offer.quotedByOrgId === vendorOrgId ? forOffer(offer) : null;
      },
    };
  },
  /*
   * Same as assembly, and more so: a fab line carries the seller's `sourcedUnitCost`, its
   * `marginBps` AND its whole duty block. Rebuilt from the QUOTED figures only.
   */
  pcb_fabrication: (db) => {
    const repo = createFabQuoteRepository(db);
    const forOffer = (offer: Awaited<ReturnType<typeof repo.findAcceptedOffer>>) => {
      if (!offer) return null;
      return {
        offerId: offer.id,
        vendorOrgId: offer.quotedByOrgId,
        currency: offer.currency,
        subtotalAmount: Number(offer.subtotalAmount),
        totalAmount: Number(offer.totalAmount),
        costBreakdown: offer.costBreakdown.map(
          (l): PoPiCostLine => ({
            ...SERVICE_LINE_DEFAULTS,
            label: l.label,
            quantity: l.quantity,
            // The QUOTED unit price: a PO is raised on what the customer was charged, never on
            // the seller's cost.
            unitCost: Number(l.quotedUnitPrice),
            amount: round2(l.quantity * Number(l.quotedUnitPrice)),
            amortization: l.amortization,
            uom: l.uom,
            packaging: l.packaging,
            taxCode: l.taxCode ?? null,
            description: l.description ?? null,
          }),
        ),
      };
    };

    return {
      forVendor: async (orgId, projectId, vendorOrgId) => {
        const offer = await repo.findAcceptedOffer(orgId, projectId);
        // Only if it is still THIS vendor's. A terminal agreement can outlive its acceptance
        // (the customer moved to another vendor), so returning "whatever is accepted now" would
        // render vendor A's rejected agreement with vendor B's price.
        return offer && offer.quotedByOrgId === vendorOrgId ? forOffer(offer) : null;
      },
    };
  },
  boxbuild: (db) => {
    const repo = createBoxBuildQuotesRepository(db);
    const reviews = createBoxBuildReviewsRepository(db);
    return {
      // A box build vendor commits to a spec it reviewed section by section, so the PO/PI steps
      // are refused until every section carries its approval — against the version it is looking
      // at now, which is what the repository's read enforces. Rejecting a PO is deliberately NOT
      // routed through here: it reduces commitment, and it is the only exit from `po_issued`.
      assertVendorMayCommit: async (customerOrgId, projectId, vendorOrgId) => {
        const unapproved = await reviews.listUnapprovedSections(
          customerOrgId,
          projectId,
          vendorOrgId,
        );
        if (unapproved.length > 0) {
          throw createError(409, 'All Box Build project requirements must be approved.', {
            code: 'REQUIREMENTS_NOT_APPROVED',
            details: {
              unapproved: unapproved.map((row) => ({
                section: row.section,
                boardIndex: row.boardIndex,
                status: row.status ?? 'pending_review',
              })),
            },
          });
        }
      },
      forVendor: async (orgId, projectId, vendorOrgId) => {
        const offer = await repo.findAcceptedOffer(orgId, projectId);
        if (!offer || offer.quotedByOrgId !== vendorOrgId) return null;
        const lines = await repo.listLinesByOfferIds([offer.id]);

        /*
         * One row per SUB-LINE, carrying the cost group it was quoted under.
         *
         * It used to be one row per GROUP, carrying `quantity: 1`, no unit, no packaging and
         * the group's total as a unit price — so a box build PO stated `Pcb Assembly — 1 —
         * ₹15,181.92` and nothing about what was in it, while the sub-lines underneath held a
         * real unit, a real packaging and a real per-unit price all along.
         *
         * The collapse was there because box build is one level deeper than the other three:
         * its offer holds group rows and each holds its own breakdown. But those sub-lines
         * are `QuoteCostLine`, which is field-for-field the same shape assembly uses, so there
         * was never a reason the paper could not print them.
         *
         * The arithmetic is unchanged: every group's sub-lines sum exactly to its own total
         * (checked across all 172 group rows, worst difference 0.00), and the subtotal and
         * total still come from the offer rather than from these rows.
         */
        const costBreakdown = lines.flatMap((l): PoPiCostLine[] => {
          // A group quoted without a breakdown keeps the old single row: its total is still
          // owed, and dropping it would make the printed lines stop adding up to the total.
          // Live on 4 of 176 group rows, so this is a path that runs, not a guard.
          const subLines = l.costBreakdown ?? [];
          if (subLines.length === 0) {
            return [
              {
                ...SERVICE_LINE_DEFAULTS,
                // The only row the group gets, so it has to name itself: a reader who sees the
                // sheet without its headings must still know what the charge was for.
                label: titleCase(l.lineKind),
                quantity: 1,
                // The QUOTED amount: a PO is raised on what the customer was charged, never on
                // the seller's cost.
                unitCost: Number(l.totalQuotedAmount),
                amount: round2(Number(l.totalQuotedAmount)),
                amortization: false,
                uom: null,
                packaging: null,
                taxCode: null,
                description: l.note,
                costGroup: l.lineKind,
              },
            ];
          }

          return subLines.map((sub) => ({
            ...SERVICE_LINE_DEFAULTS,
            label: sub.label,
            quantity: sub.quantity,
            unitCost: Number(sub.quotedUnitPrice),
            amount: round2(sub.quantity * Number(sub.quotedUnitPrice)),
            amortization: sub.amortization,
            uom: sub.uom,
            packaging: sub.packaging,
            taxCode: sub.taxCode ?? null,
            description: sub.description ?? null,
            // The RAW kind, not a display string: a reader has to be able to group and filter
            // on it without matching English. The renderers title-case it for the heading.
            costGroup: l.lineKind,
          }));
        });
        return {
          offerId: offer.id,
          vendorOrgId: offer.quotedByOrgId,
          currency: offer.currency,
          subtotalAmount: Number(offer.subtotalAmount),
          totalAmount: Number(offer.totalAmount),
          costBreakdown,
        };
      },
    };
  },
};

/** Instantiate the per-kind accepted-offer resolvers with the request-scoped db. `null` marks a
 *  kind the PO/PI flow doesn't support. */
export const buildAcceptedQuoteResolvers = (
  db: DbClient,
): Record<ProjectType, AcceptedQuoteResolver | null> => {
  const entries = Object.entries(RESOLVER_FACTORIES) as [
    ProjectType,
    ((db: DbClient) => AcceptedQuoteResolver) | null,
  ][];
  return Object.fromEntries(
    entries.map(([type, make]) => [type, make ? make(db) : null]),
  ) as Record<ProjectType, AcceptedQuoteResolver | null>;
};
