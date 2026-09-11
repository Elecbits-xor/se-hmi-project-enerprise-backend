import createError from 'http-errors';
import type { Logger } from 'pino';
import type { BoxBuildQuoteLineRow } from '../../db/schema/index.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { toBoxBuildQuoteOffer } from './boxbuild.quotes.dto.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import type {
  BoxBuildQuoteList,
  BoxBuildQuoteOffer,
  CreateBoxBuildQuoteOfferInput,
} from './boxbuild.quotes.schema.js';

/**
 * Box build quoting, vendor side. Functions + DI.
 *
 * A vendor saves each category of its offer separately but forwards the offer whole: a box
 * build is accepted from one vendor as one sheet — one order, one seller — unlike component
 * sourcing, where a customer accepts line by line across vendors.
 *
 * Every entry point goes through `rfq.resolveInvitedVendor`: a project never shared with the
 * vendor is a 404, and a revoked relationship a 403. The requirements behind a box build quote
 * are the customer's confidential IP, so a severed relationship ends access rather than leaving
 * it read-only the way chat history is.
 */
export const createBoxBuildQuotesService = (deps: {
  repo: BoxBuildQuotesRepository;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  log: Logger;
}) => {
  const { repo, rfq, log } = deps;

  /** The customer's box build project a vendor is acting on, gated by the RFQ share. A share of
   *  a project of any other kind is a 404 here, since the share alone does not make it one. */
  const resolveVendorProject = async (projectId: string, vendorOrgId: string) => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, vendorOrgId);
    const project = await repo.findProject(customerOrgId, projectId);
    if (!project) throw createError(404, 'Box build project not found');
    return project;
  };

  /**
   * Create the caller's offer header on a customer's box build.
   *
   * Refused until the customer has submitted their requirements: a quote against a form that is
   * still being edited prices a spec the vendor cannot rely on. The basis (`totalUnits`,
   * `boardsCount`) is copied from the project, so a later change to the project reads as a
   * different basis rather than silently revaluing the offer. One offer per member — a second is
   * a 409, and the member edits the one they have.
   */
  const createOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: CreateBoxBuildQuoteOfferInput,
  ): Promise<BoxBuildQuoteOffer> => {
    const project = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);

    if (project.phase !== 'REQUIREMENTS_SUBMITTED') {
      throw createError(
        409,
        'The customer has not submitted the requirements for this project yet',
        { code: 'BOXBUILD_REQUIREMENTS_NOT_SUBMITTED' },
      );
    }

    const created = await repo.createOffer({
      customerOrgId: project.orgId,
      projectId: project.id,
      quotedByOrgId: ctx.vendorOrgId,
      membershipId: ctx.membershipId,
      currency: input.currency,
      taxRateBps: input.taxRateBps,
      note: input.note ?? null,
      totalUnits: project.totalUnits,
      boardsCount: project.boardsCount,
    });
    if (!created) {
      throw createError(
        409,
        'You already have a quote for this project; edit it instead',
        {
          code: 'BOXBUILD_QUOTE_EXISTS',
        },
      );
    }

    log.info(
      { offerId: created.id, projectId: project.id, vendorOrgId: ctx.vendorOrgId },
      'box build offer created',
    );

    // Re-read with the org and author names so the response matches the list exactly.
    const offer = await repo.findOfferWithMember(created.id);
    if (!offer) throw createError(404, 'Offer not found');
    return toBoxBuildQuoteOffer(offer, []);
  };

  /**
   * The vendor org's own offers on a project — every team member's plus the owner's, never
   * another org's — each with its saved categories and the ones still missing, and which offer
   * is currently forwarded. Any vendor member of the org may read it; the owner uses it to pick
   * what to forward.
   */
  const listOffersAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<BoxBuildQuoteList> => {
    await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);

    const [offers, selection] = await Promise.all([
      repo.listOffersByOrg(ctx.projectId, ctx.vendorOrgId),
      repo.findOrgSelectionByOrg(ctx.projectId, ctx.vendorOrgId),
    ]);
    // Scoped by the offers just read, which are already this (project, vendor org)'s own.
    const lines = await repo.listLinesByOfferIds(offers.map((offer) => offer.id));

    const linesByOffer = new Map<string, BoxBuildQuoteLineRow[]>();
    for (const line of lines) {
      const bucket = linesByOffer.get(line.offerId);
      if (bucket) bucket.push(line);
      else linesByOffer.set(line.offerId, [line]);
    }

    return {
      offers: offers.map((offer) =>
        toBoxBuildQuoteOffer(offer, linesByOffer.get(offer.id) ?? []),
      ),
      forwardedOfferId: selection?.selectedOfferId ?? null,
    };
  };

  return { createOfferAsVendor, listOffersAsVendor };
};

export type BoxBuildQuotesService = ReturnType<typeof createBoxBuildQuotesService>;
