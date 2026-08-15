import createError from 'http-errors';
import {
  toAssemblyQuoteOffer,
  toAssemblyQuoteOrgSelection,
} from './assembly.quotes.dto.js';
import type { AssemblyQuotesRepository } from './assembly.quotes.repository.js';
import type {
  AddAssemblyQuoteInput,
  AssemblyQuoteOffer,
  AssemblyQuoteOrgSelection,
  ForwardAssemblyQuoteInput,
} from './assembly.quotes.schema.js';

/**
 * Assembly-quote business logic. A quoting-side member submits an offer for an assembly
 * project: get-or-create the project's quote sheet, price the offer from its lines, and
 * insert it. One offer per member — a second is a 409 (modify instead). Functions + DI.
 *
 * Amounts are kept in RUPEES (major units) as the vendor quoted; the assembly checkout
 * contributor converts to paise when it builds the order.
 */
export const createAssemblyQuotesService = (deps: { repo: AssemblyQuotesRepository }) => {
  const { repo } = deps;

  /**
   * Add the caller's offer to a project's assembly quote. `ctx.customerOrgId`/`projectId` name
   * the customer's project (from the path); `quotedByOrgId`/`membershipId` are the acting
   * vendor/platform org + person.
   */
  const addOffer = async (
    ctx: {
      customerOrgId: string;
      projectId: string;
      quotedByOrgId: string;
      membershipId: string;
    },
    input: AddAssemblyQuoteInput,
  ): Promise<AssemblyQuoteOffer> => {
    // The quote must target an assembly project the customer org owns.
    if (!(await repo.findProject(ctx.customerOrgId, ctx.projectId))) {
      throw createError(404, 'Project not found');
    }

    const quote = await repo.getOrCreateQuote(ctx.customerOrgId, ctx.projectId);

    // One offer per member — tell them to modify the existing one instead of adding a second.
    if (await repo.findOfferByMember(quote.id, ctx.membershipId)) {
      throw createError(
        409,
        'You already have a quote for this project; modify it instead',
        { code: 'ASSEMBLY_QUOTE_EXISTS' },
      );
    }

    // Backend prices the offer from the lines (Σ quantity × unitCost), in rupees; no margin yet.
    const subtotal = input.costBreakdown.reduce(
      (sum, line) => sum + line.unitCost * line.quantity,
      0,
    );
    const total = subtotal;
    if (!Number.isFinite(total) || total <= 0) {
      throw createError(400, 'Quote total must be a positive amount', {
        code: 'ASSEMBLY_QUOTE_BAD_TOTAL',
      });
    }

    const offer = await repo.insertOffer({
      assemblyQuoteId: quote.id,
      projectId: ctx.projectId,
      orgId: ctx.customerOrgId,
      quotedByOrgId: ctx.quotedByOrgId,
      quotedByMembershipId: ctx.membershipId,
      currency: input.currency,
      boardsCount: input.boardsCount,
      costBreakdown: input.costBreakdown,
      // numeric(14,2) columns — store as fixed-2 strings so the paise are exact.
      subtotalAmount: subtotal.toFixed(2),
      totalAmount: total.toFixed(2),
      note: input.note ?? null,
    });

    return toAssemblyQuoteOffer(offer);
  };

  /**
   * Forward (send to the client) one of the caller org's team member offers — tier 2. The
   * offer must belong to THIS project and be authored by the caller's org (an org forwards
   * only its own). Upserts the org's single forwarded pick.
   */
  const forwardOffer = async (
    ctx: {
      customerOrgId: string;
      projectId: string;
      quotedByOrgId: string;
      membershipId: string;
    },
    input: ForwardAssemblyQuoteInput,
  ): Promise<AssemblyQuoteOrgSelection> => {
    if (!(await repo.findProject(ctx.customerOrgId, ctx.projectId))) {
      throw createError(404, 'Project not found');
    }

    const offer = await repo.findOffer(input.offerId);
    // Must be an offer of this project, this customer, authored by the caller's org — else a
    // 404 (don't reveal offers of other projects/orgs).
    if (
      !offer ||
      offer.projectId !== ctx.projectId ||
      offer.orgId !== ctx.customerOrgId ||
      offer.quotedByOrgId !== ctx.quotedByOrgId
    ) {
      throw createError(404, 'Offer not found for this project');
    }

    const selection = await repo.upsertOrgSelection({
      assemblyQuoteId: offer.assemblyQuoteId,
      projectId: ctx.projectId,
      orgId: ctx.customerOrgId,
      quotedByOrgId: ctx.quotedByOrgId,
      selectedByMembershipId: ctx.membershipId,
      selectedOfferId: offer.id,
    });

    return toAssemblyQuoteOrgSelection(selection);
  };

  /**
   * Resolve the customer org a vendor is quoting from the project id it was given (the vendor
   * doesn't pass the customer org — it comes from the project). 404 if the project doesn't
   * exist. No relationship gate today — a vendor may quote any assembly project it has the id
   * for; RFQ-share/assignment visibility gates come later (see docs/14).
   */
  const resolveVendorProject = async (projectId: string): Promise<string> => {
    const project = await repo.findAssemblyProjectById(projectId);
    if (!project) throw createError(404, 'Project not found');
    return project.orgId;
  };

  /** Vendor entry point for adding an offer — the vendor org is the caller's own org. */
  const addOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: AddAssemblyQuoteInput,
  ): Promise<AssemblyQuoteOffer> => {
    const customerOrgId = await resolveVendorProject(ctx.projectId);
    return addOffer(
      {
        customerOrgId,
        projectId: ctx.projectId,
        quotedByOrgId: ctx.vendorOrgId,
        membershipId: ctx.membershipId,
      },
      input,
    );
  };

  /** Vendor entry point for forwarding a team member's offer to the client. */
  const forwardOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: ForwardAssemblyQuoteInput,
  ): Promise<AssemblyQuoteOrgSelection> => {
    const customerOrgId = await resolveVendorProject(ctx.projectId);
    return forwardOffer(
      {
        customerOrgId,
        projectId: ctx.projectId,
        quotedByOrgId: ctx.vendorOrgId,
        membershipId: ctx.membershipId,
      },
      input,
    );
  };

  return { addOffer, forwardOffer, addOfferAsVendor, forwardOfferAsVendor };
};

export type AssemblyQuotesService = ReturnType<typeof createAssemblyQuotesService>;
