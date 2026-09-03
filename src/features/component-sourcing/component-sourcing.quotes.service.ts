import createError from 'http-errors';
import type { Logger } from 'pino';
import type { RfqService } from '../rfq/rfq.service.js';
import {
  orderQuantityOf,
  toCsQuotableLine,
  toCsQuoteOffer,
} from './component-sourcing.quotes.dto.js';
import type {
  CsQuotesRepository,
  QuotableLineRow,
} from './component-sourcing.quotes.repository.js';
import type {
  AddCsQuotesInput,
  AddCsQuotesResult,
  CsQuoteList,
  CsQuoteOffer,
  SetCsForwardedOffersInput,
  SetCsForwardedOffersResult,
  UpdateCsQuoteInput,
} from './component-sourcing.quotes.schema.js';

/**
 * Vendor-side component-sourcing quoting: a vendor prices a customer's BOM line by line, its
 * owner forwards the lines it wants the customer to see, and the customer accepts per line.
 *
 * Mirrors fab.quote.service.ts, with one structural difference that shapes every rule here: fab
 * settles per PROJECT, this settles per LINE. So the accept-lock, the forwarding decision and the
 * RFQ status are all evaluated against a set of lines rather than a single quote (docs/20 §2).
 */

interface Deps {
  repo: CsQuotesRepository;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'markSubmitted' | 'markPending'>;
  log: Logger;
}

/** A line the write could not touch. Reported, not thrown: one locked line out of a hundred must
 *  not reject the other ninety-nine, or a vendor can never revise a partly-accepted BOM. */
type Skipped = AddCsQuotesResult['skipped'][number];

export const createCsQuotesService = (deps: Deps) => {
  const { repo, rfq, log } = deps;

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
    const project = await repo.findCsProject(projectId);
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
  ): Promise<{ lines: QuotableLineRow[]; offersByLine: Map<string, CsQuoteOffer[]> }> => {
    const lines = await repo.listQuotableLines(projectId, vendorOrgId);
    const forwardedByLine = new Map(lines.map((l) => [l.lineId, l.forwardedOfferId]));
    const offers = await repo.listOwnOffers(
      lines.map((l) => l.lineId),
      vendorOrgId,
    );

    const offersByLine = new Map<string, CsQuoteOffer[]>();
    for (const offer of offers) {
      const mapped = toCsQuoteOffer(offer, forwardedByLine.get(offer.lineId) ?? null);
      const bucket = offersByLine.get(offer.lineId);
      if (bucket) bucket.push(mapped);
      else offersByLine.set(offer.lineId, [mapped]);
    }
    return { lines, offersByLine };
  };

  /** The vendor's quoting grid: every line it may price, with its own offers only. */
  const listQuotesAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<CsQuoteList> => {
    await resolveProject(ctx.projectId, ctx.vendorOrgId);
    const { lines, offersByLine } = await loadGrid(ctx.projectId, ctx.vendorOrgId);
    return {
      projectId: ctx.projectId,
      lineCount: lines.length,
      lines: lines.map((line) =>
        toCsQuotableLine(line, offersByLine.get(line.lineId) ?? []),
      ),
    };
  };

  /**
   * Bulk add/revise the caller's own prices. Upsert per (line, member), so a second post revises
   * rather than conflicting — the difference between fab, where one offer per project makes
   * add-vs-edit a meaningful distinction, and a 100-line BOM where it is only friction.
   *
   * Lines the customer has already accepted from THIS org are skipped, not rejected: the quote is
   * a commitment once accepted (docs/20 §4.6), but the rest of the BOM stays revisable.
   */
  const addQuotesAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: AddCsQuotesInput,
  ): Promise<AddCsQuotesResult> => {
    const { customerOrgId } = await resolveProject(ctx.projectId, ctx.vendorOrgId);
    const { lines } = await loadGrid(ctx.projectId, ctx.vendorOrgId);
    const lineById = new Map(lines.map((l) => [l.lineId, l]));

    const skipped: Skipped[] = [];
    const entries: Parameters<CsQuotesRepository['upsertOwnOffers']>[0]['entries'] = [];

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
    input: UpdateCsQuoteInput,
  ): Promise<CsQuoteOffer> => {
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
   * forwarded is a working note the customer never sees (docs/20 §6.3).
   *
   * The whole list applies in one transaction because a half-forwarded basket reads to the
   * customer as a complete quote, which is worse than no quote at all (docs/20 §11 case 8).
   */
  const setForwardedOffersAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: SetCsForwardedOffersInput,
  ): Promise<SetCsForwardedOffersResult> => {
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

export type CsQuotesService = ReturnType<typeof createCsQuotesService>;
