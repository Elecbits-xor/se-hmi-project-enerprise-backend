import createError from 'http-errors';
import { DEFAULT_OFFER_CURRENCY } from '../../shared/constants/constants.js';
import type { Logger } from 'pino';
import type {
  DistributorCategoriesService,
  FiledCategory,
} from '../distributor-categories/distributor-categories.service.js';
import type { RfqService } from '../rfq/rfq.service.js';
import {
  orderQuantityOf,
  toSourcingQuotableLine,
  toSourcingQuoteOffer,
} from './sourcing.vendor-quotes.dto.js';
import type {
  SourcingVendorQuotesRepository,
  QuotableLineRow,
} from './sourcing.vendor-quotes.repository.js';
import type {
  AddSourcingQuotesInput,
  AddSourcingQuotesResult,
  SourcingQuoteList,
  SourcingQuoteOffer,
  SetSourcingForwardedOffersInput,
  SetSourcingForwardedOffersResult,
  UpdateSourcingQuoteInput,
} from './sourcing.vendor-quotes.schema.js';
import type { MirrorRepository } from './sourcing.mirror.repository.js';

/**
 * Vendor-side component-sourcing quoting: a vendor prices a customer's BOM line by line, its
 * owner forwards the lines it wants the customer to see, and the customer accepts per line.
 *
 * Mirrors fab.quote.service.ts, with one structural difference that shapes every rule here: fab
 * settles per PROJECT, this settles per LINE. So the accept-lock, the forwarding decision and the
 * RFQ status are all evaluated against a set of lines rather than a single quote (docs/23 §8).
 */

interface Deps {
  repo: SourcingVendorQuotesRepository;
  /** Carries a quote on a copied project back to the project it was copied from. A no-op
   *  for every project that is not a copy, which is almost all of them. */
  mirror: MirrorRepository;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'markSubmitted' | 'markPending'>;
  /**
   * The distributor-category mapping, for a catalogued part's category. Optional on the same
   * terms as inward's: absent, a line keeps its price and loses only the component block, which
   * is better than a grid that will not load because a lookup is unwired.
   */
  distributorCategories?: Pick<DistributorCategoriesService, 'fileUnderMany'>;
  log: Logger;
}

/** A line the write could not touch. Reported, not thrown: one locked line out of a hundred must
 *  not reject the other ninety-nine, or a vendor can never revise a partly-accepted BOM. */
type Skipped = AddSourcingQuotesResult['skipped'][number];

export const createSourcingVendorQuotesService = (deps: Deps) => {
  const { repo, rfq, log, mirror, distributorCategories } = deps;

  /**
   * The gate every entry point runs first: prove this vendor org was invited to this project, and
   * hand back the customer org that owns it. Throws 403/404 from the RFQ service — a vendor that
   * was never shared the project cannot tell it apart from one that does not exist.
   */
  const resolveProject = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<{ customerOrgId: string }> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, vendorOrgId);
    const project = await repo.findSourcingProject(projectId);
    if (!project) {
      // Shared, but not a component-sourcing project — a fab id on the CS route.
      throw createError(404, 'Component-sourcing project not found', {
        code: 'CS_PROJECT_NOT_FOUND',
      });
    }
    return { customerOrgId };
  };

  /** Lines + this org's offers, assembled. Shared by the read endpoint and by the writes, which
   *  need the same line facts to validate against. */
  const loadGrid = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<{
    lines: QuotableLineRow[];
    offersByLine: Map<string, SourcingQuoteOffer[]>;
  }> => {
    const lines = await repo.listQuotableLines(projectId, vendorOrgId);
    const forwardedByLine = new Map(lines.map((l) => [l.lineId, l.forwardedOfferId]));
    const offers = await repo.listOwnOffers(
      lines.map((l) => l.lineId),
      vendorOrgId,
    );

    const offersByLine = new Map<string, SourcingQuoteOffer[]>();
    for (const offer of offers) {
      const mapped = toSourcingQuoteOffer(
        offer,
        forwardedByLine.get(offer.lineId) ?? null,
      );
      const bucket = offersByLine.get(offer.lineId);
      if (bucket) bucket.push(mapped);
      else offersByLine.set(offer.lineId, [mapped]);
    }
    return { lines, offersByLine };
  };

  /**
   * A vendor's offers on one project must share ONE currency.
   *
   * The comparison grid puts every vendor's price on the same line, and a PO is raised per
   * (project, vendor) — so a vendor contradicting itself across currencies produces a basket with
   * no honest total, which PO/PI can then only refuse (docs/23 §16). Holding it here means the
   * mixed state is never created, rather than discovered later by a customer who cannot tell which
   * lines to fix.
   *
   * NOT applied per project: two different vendors may quote in two different currencies, because
   * each gets its own PO, its own order and its own total.
   */
  const assertCurrencyConsistent = async (ctx: {
    vendorOrgId: string;
    projectId: string;
    currency: string;
    /** Lines this write replaces — their existing currency does not constrain the new one. */
    replacingLineIds: string[];
  }): Promise<void> => {
    // The platform vendor's prices come from distributors that quote USD, and enrichment writes
    // those offers without passing through here — so pin it rather than let a hand-entered offer
    // create a mix the worker would then complete.
    if (
      ctx.currency !== DEFAULT_OFFER_CURRENCY &&
      (await repo.isPlatformVendor(ctx.vendorOrgId))
    ) {
      throw createError(
        409,
        `The platform vendor quotes in ${DEFAULT_OFFER_CURRENCY} only`,
        { code: 'VENDOR_CURRENCY_MISMATCH' },
      );
    }

    const existing = await repo.findOfferCurrencies(
      ctx.projectId,
      ctx.vendorOrgId,
      ctx.replacingLineIds,
    );
    const clash = existing.find((c) => c !== ctx.currency);
    if (clash) {
      throw createError(
        409,
        `This project is already quoted in ${clash}; a vendor cannot mix currencies on one project`,
        { code: 'VENDOR_CURRENCY_MISMATCH' },
      );
    }
  };

  /** The vendor's quoting grid: every line it may price, with its own offers only. */
  const listQuotesAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<SourcingQuoteList> => {
    await resolveProject(ctx.projectId, ctx.vendorOrgId);
    const { lines, offersByLine } = await loadGrid(ctx.projectId, ctx.vendorOrgId);

    // One lookup for the whole grid rather than one per line: the parts repeat across a BOM.
    const parts = lines.flatMap((line) => (line.component ? [line.component] : []));
    const categories =
      parts.length > 0 && distributorCategories
        ? await distributorCategories.fileUnderMany(parts)
        : new Map<string, FiledCategory>();

    return {
      projectId: ctx.projectId,
      lineCount: lines.length,
      lines: lines.map((line) =>
        toSourcingQuotableLine(
          line,
          offersByLine.get(line.lineId) ?? [],
          (line.component && categories.get(line.component.id)) ?? null,
        ),
      ),
    };
  };

  /**
   * Bulk add/revise the caller's own prices. Upsert per (line, member), so a second post revises
   * rather than conflicting — the difference between fab, where one offer per project makes
   * add-vs-edit a meaningful distinction, and a 100-line BOM where it is only friction.
   *
   * Lines the customer has already accepted from THIS org are skipped, not rejected: the quote is
   * a commitment once accepted (docs/23 §10), but the rest of the BOM stays revisable.
   */
  const addQuotesAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: AddSourcingQuotesInput,
  ): Promise<AddSourcingQuotesResult> => {
    const { customerOrgId } = await resolveProject(ctx.projectId, ctx.vendorOrgId);
    const { lines } = await loadGrid(ctx.projectId, ctx.vendorOrgId);
    const lineById = new Map(lines.map((l) => [l.lineId, l]));

    const skipped: Skipped[] = [];
    const entries: Parameters<
      SourcingVendorQuotesRepository['upsertOwnOffers']
    >[0]['entries'] = [];

    for (const quote of input.quotes) {
      const line = lineById.get(quote.lineId);
      if (!line) {
        skipped.push({ lineId: quote.lineId, reason: 'LINE_NOT_FOUND' });
        continue;
      }
      if (
        line.acceptedOrgSelectionId !== null &&
        line.acceptedOrgSelectionId === line.selectionId
      ) {
        skipped.push({ lineId: quote.lineId, reason: 'ACCEPTED_LOCKED' });
        continue;
      }
      entries.push({ ...quote, orderQuantity: orderQuantityOf(line) });
    }

    if (entries.length === 0) {
      // Nothing writable. Not an error — the report is the answer.
      return { offers: [], skipped };
    }

    // A property of the whole request, not of individual lines — so it throws rather than joining
    // `skipped`. Checked on the entries that will actually be written, after the accept-lock
    // filter above.
    const currencies = new Set(entries.map((e) => e.currency));
    if (currencies.size > 1) {
      throw createError(400, 'All quotes in one request must share a currency', {
        code: 'QUOTE_CURRENCY_MIXED',
      });
    }
    await assertCurrencyConsistent({
      vendorOrgId: ctx.vendorOrgId,
      projectId: ctx.projectId,
      currency: entries[0].currency,
      replacingLineIds: entries.map((e) => e.lineId),
    });

    const offerIds = await repo.upsertOwnOffers({
      vendorOrgId: ctx.vendorOrgId,
      membershipId: ctx.membershipId,
      customerOrgId,
      entries,
    });

    log.info(
      {
        projectId: ctx.projectId,
        vendorOrgId: ctx.vendorOrgId,
        priced: entries.length,
        skipped: skipped.length,
      },
      'vendor priced component-sourcing lines',
    );

    /*
     * NOTHING IS MIRRORED HERE, and that is the fix for the asymmetry this endpoint used to
     * carry. Submitting a price is not offering it to anyone: it used to mirror on save, so a
     * price a vendor had typed but never forwarded became elecbits' marked-up offer on the
     * customer's project — and `mirrorSettledLine` ends by selecting it, so it was forwarded
     * to the customer too. The vendor's own forward gate was bypassed entirely.
     *
     * Fabrication and assembly both mirror on the FORWARD, and component sourcing now does the
     * same: see `setForwardedOffersAsVendor` below. The enrichment worker keeps its own
     * trigger, because a distributor has no one to press the button — that is this service's
     * equivalent of fab's `quoteProjectByApi` auto-forward.
     */
    // Re-read so the response carries the stored rows, not the request echoed back — MOQ can
    // change `adjustedQty`, and `lineTotal` follows from it.
    const written = new Set(offerIds);
    const { lines: fresh, offersByLine } = await loadGrid(ctx.projectId, ctx.vendorOrgId);
    const offers = fresh
      .flatMap((line) => offersByLine.get(line.lineId) ?? [])
      .filter((offer) => written.has(offer.id));

    return { offers, skipped };
  };

  /**
   * Edit one offer. The author may always edit their own; an org owner may edit anyone's — fab's
   * rule, and the reason this endpoint exists alongside the bulk one, which can only ever write
   * as the caller.
   */
  const updateQuoteAsVendor = async (
    ctx: {
      vendorOrgId: string;
      projectId: string;
      offerId: string;
      membershipId: string;
      role: string;
    },
    input: UpdateSourcingQuoteInput,
  ): Promise<SourcingQuoteOffer> => {
    await resolveProject(ctx.projectId, ctx.vendorOrgId);

    const offer = await repo.findOwnOffer(ctx.offerId, ctx.projectId, ctx.vendorOrgId);
    if (!offer) throw createError(404, 'Offer not found', { code: 'OFFER_NOT_FOUND' });

    const isAuthor = offer.quotedByMembershipId === ctx.membershipId;
    if (!isAuthor && ctx.role !== 'owner') {
      throw createError(403, 'Only the author or an org owner may modify this offer', {
        code: 'NOT_OFFER_AUTHOR',
      });
    }
    if (offer.isAccepted) {
      throw createError(
        409,
        'The customer has accepted this quote; it can no longer be modified',
        {
          code: 'OFFER_ACCEPTED',
        },
      );
    }

    await assertCurrencyConsistent({
      vendorOrgId: ctx.vendorOrgId,
      projectId: ctx.projectId,
      currency: input.currency,
      replacingLineIds: [offer.lineId],
    });

    await repo.updateOffer(ctx.offerId, ctx.vendorOrgId, {
      ...input,
      lineId: offer.lineId,
      orderQuantity: offer.orderQuantity,
    });

    const { lines, offersByLine } = await loadGrid(ctx.projectId, ctx.vendorOrgId);
    const updated = lines
      .flatMap((line) => offersByLine.get(line.lineId) ?? [])
      .find((row) => row.id === ctx.offerId);
    // The row was just written inside the same request, so its absence would mean a concurrent
    // delete — surface it as a 404 rather than returning a half-shaped response.
    if (!updated) throw createError(404, 'Offer not found', { code: 'OFFER_NOT_FOUND' });
    return updated;
  };

  /**
   * Bulk forward / withdraw. Forwarding is what submits a quote to the customer — an offer nobody
   * forwarded is a working note the customer never sees (docs/23 §7).
   *
   * The whole list applies in one transaction because a half-forwarded basket reads to the
   * customer as a complete quote, which is worse than no quote at all (docs/23 §8).
   */
  const setForwardedOffersAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: SetSourcingForwardedOffersInput,
  ): Promise<SetSourcingForwardedOffersResult> => {
    const { customerOrgId } = await resolveProject(ctx.projectId, ctx.vendorOrgId);
    const { lines, offersByLine } = await loadGrid(ctx.projectId, ctx.vendorOrgId);
    const lineById = new Map(lines.map((l) => [l.lineId, l]));

    const skipped: Skipped[] = [];
    const applicable: { lineId: string; offerId: string | null }[] = [];

    for (const forward of input.forwards) {
      const line = lineById.get(forward.lineId);
      if (!line) {
        skipped.push({ lineId: forward.lineId, reason: 'LINE_NOT_FOUND' });
        continue;
      }
      if (
        line.acceptedOrgSelectionId !== null &&
        line.acceptedOrgSelectionId === line.selectionId
      ) {
        // Withdrawing a quote the customer already accepted would pull the rug out from under a
        // commitment. Un-accepting is theirs to do, not ours.
        skipped.push({ lineId: forward.lineId, reason: 'ACCEPTED_LOCKED' });
        continue;
      }
      // Forwarding something that is not ours, or not on this line, would let a vendor point the
      // customer at another org's price.
      if (
        forward.offerId !== null &&
        !(offersByLine.get(forward.lineId) ?? []).some((o) => o.id === forward.offerId)
      ) {
        skipped.push({ lineId: forward.lineId, reason: 'OFFER_NOT_FOUND' });
        continue;
      }
      applicable.push(forward);
    }

    if (applicable.length === 0) {
      // Nothing changed, so the status cannot have changed either — report what stands.
      const stillForwarded = lines.some((l) => l.forwardedOfferId !== null);
      return {
        forwarded: 0,
        withdrawn: 0,
        skipped,
        recipientStatus: stillForwarded ? 'submitted' : 'pending',
        selections: [],
      };
    }

    const { selections, remaining } = await repo.applyForwards({
      projectId: ctx.projectId,
      customerOrgId,
      vendorOrgId: ctx.vendorOrgId,
      membershipId: ctx.membershipId,
      forwards: applicable,
    });

    /*
     * Forwarding = offering the price to the buyer, so this is where the mirror belongs.
     *
     * On a copy, the buyer is the platform vendor and the price it has just been offered has
     * to become its OWN offer on the customer's project, marked up (note 40) — the same thing
     * fabrication and assembly do in `setForwardedOffer`. It used to happen when the vendor
     * SAVED the quote, which published a price they had never forwarded.
     *
     * Driven by `selections`, which is what `applyForwards` just returned: one entry per line
     * the vendor acted on. Both directions matter — a forward adds the price on the origin,
     * and a withdrawal (`offerId: null`) has to take it away again, which `mirrorSettledLine`
     * does by pruning mirrors that no longer answer to a forwarded offer.
     *
     * ⚠️ Never allowed to fail the forward. The selection is written and correct; a mirror
     * that throws must not turn a successful forward into an error.
     */
    for (const selection of selections) {
      try {
        const outcome = await mirror.mirrorSettledLine(selection.lineId);
        if (outcome.skipped === 'NOT_A_COPY') continue;
        log.info(
          { lineId: selection.lineId, projectId: ctx.projectId, ...outcome },
          'mirrored a forwarded component-sourcing quote onto the origin project',
        );
      } catch (err) {
        log.error(
          { lineId: selection.lineId, projectId: ctx.projectId, err },
          'mirror failed after a forward; a re-copy can carry it across',
        );
      }
    }

    // Derived from what survives the write, never from the request: withdrawing 10 of 60 lines is
    // an all-null body from a vendor who is still very much submitted.
    const recipientStatus = remaining > 0 ? 'submitted' : 'pending';
    if (recipientStatus === 'submitted') {
      await rfq.markSubmitted(ctx.projectId, ctx.vendorOrgId);
    } else {
      await rfq.markPending(ctx.projectId, ctx.vendorOrgId);
    }

    log.info(
      {
        projectId: ctx.projectId,
        vendorOrgId: ctx.vendorOrgId,
        applied: applicable.length,
        remaining,
        recipientStatus,
      },
      'vendor updated component-sourcing forwards',
    );

    return {
      forwarded: applicable.filter((f) => f.offerId !== null).length,
      withdrawn: applicable.filter((f) => f.offerId === null).length,
      skipped,
      recipientStatus,
      selections,
    };
  };

  return {
    listQuotesAsVendor,
    addQuotesAsVendor,
    updateQuoteAsVendor,
    setForwardedOffersAsVendor,
  };
};

export type SourcingVendorQuotesService = ReturnType<
  typeof createSourcingVendorQuotesService
>;
