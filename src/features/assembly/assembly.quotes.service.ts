import createError from 'http-errors';
import type { RoleName } from '../../shared/constants/constants.js';
import type { PackagingRepository } from '../packaging/packaging.repository.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import type { UomRepository } from '../uom/uom.repository.js';
import {
  priceAssemblyOffer,
  priceAssemblyTax,
  type ResolvedAssemblyCostLineInput,
} from './assembly.quotes.pricing.js';
import {
  toAssemblyQuoteOffer,
  toAssemblyQuoteOfferWithMember,
  toAssemblyQuoteOrgSelection,
  toCustomerForwardedQuote,
} from './assembly.quotes.dto.js';
import type { AssemblyQuotesRepository } from './assembly.quotes.repository.js';
import type {
  AcceptedQuoteResult,
  AddAssemblyQuoteInput,
  AssemblyQuoteList,
  AssemblyQuoteOffer,
  AssemblyQuoteOrgSelection,
  CustomerQuoteList,
  SetAcceptedQuoteInput,
  SetForwardedOfferInput,
} from './assembly.quotes.schema.js';

/**
 * Assembly-quote business logic. A quoting-side member submits an offer for an assembly
 * project: get-or-create the project's quote sheet, price the offer from its lines, and
 * insert it. One offer per member — a second is a 409 (modify instead). Functions + DI.
 *
 * Amounts are kept in RUPEES (major units) as the vendor quoted; the assembly checkout
 * contributor converts to paise when it builds the order. Under MCMA the offer's amounts are
 * the QUOTED figures — what the customer is charged — and the vendor's own cost never leaves
 * the cost breakdown.
 */
export const createAssemblyQuotesService = (deps: {
  repo: AssemblyQuotesRepository;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'markSubmitted' | 'markPending'>;
  poPi: Pick<PoPiRepository, 'findActiveByProject'>;
  uoms: Pick<UomRepository, 'findActiveByIds'>;
  packagings: Pick<PackagingRepository, 'findActiveByIds'>;
}) => {
  const { repo, rfq, poPi, uoms, packagings } = deps;

  /**
   * Turn each cost line's `uomId` / `packagingId` into a frozen snapshot.
   *
   * Both catalogues are read in one query each, whatever the line count. An id that does not
   * come back is either unknown or retired — the repositories filter to active — and either way
   * the save is refused here, naming the offending id, rather than storing a snapshot the
   * catalogue would not recognise.
   */
  const resolveCostLineCatalogues = async (
    lines: AddAssemblyQuoteInput['costBreakdown'],
  ): Promise<ResolvedAssemblyCostLineInput[]> => {
    const [uomById, packagingById] = await Promise.all([
      uoms.findActiveByIds([...new Set(lines.map((l) => l.uomId))]),
      packagings.findActiveByIds([
        ...new Set(lines.flatMap((l) => (l.packagingId ? [l.packagingId] : []))),
      ]),
    ]);

    return lines.map((line) => {
      const uom = uomById.get(line.uomId);
      if (!uom) {
        throw createError(
          400,
          `Unit of measure ${line.uomId} is unknown or no longer active`,
          { code: 'ASSEMBLY_QUOTE_UOM_INVALID' },
        );
      }
      const packaging = line.packagingId ? packagingById.get(line.packagingId) : null;
      if (line.packagingId && !packaging) {
        throw createError(
          400,
          `Packaging ${line.packagingId} is unknown or no longer active`,
          { code: 'ASSEMBLY_QUOTE_PACKAGING_INVALID' },
        );
      }

      const { uomId: _uomId, packagingId: _packagingId, ...rest } = line;
      return { ...rest, uom, packaging: packaging ?? null };
    });
  };

  /**
   * Resolve the catalogues and price an offer from its lines. Shared by add + update so both
   * price the same way — the one thing about this pair that must never diverge.
   *
   * Returns the offer's columns in the shapes they are stored in: the breakdown as priced lines,
   * and the header amounts as rupee strings for `numeric(14,2)`. The totals are the QUOTED
   * figures; `totalSourcedCost` and `totalMargin` are not stored, because the breakdown carries
   * every number they are derived from and a stored copy is one more thing to keep true.
   */
  const priceOffer = async (input: AddAssemblyQuoteInput) => {
    const resolved = await resolveCostLineCatalogues(input.costBreakdown);
    const priced = priceAssemblyOffer(resolved);

    // An offer that comes to nothing is a mis-typed offer, not a free one: the customer can
    // accept it and checkout would then charge zero.
    if (!priced.isPositive) {
      throw createError(400, 'Quote total must be a positive amount', {
        code: 'ASSEMBLY_QUOTE_BAD_TOTAL',
      });
    }
    if (!priced.fits) {
      throw createError(400, 'This quote total is larger than a quote can hold', {
        code: 'ASSEMBLY_QUOTE_AMOUNT_TOO_LARGE',
      });
    }

    // Tax is one rate on the whole offer, applied once to the subtotal. Done after the lines
    // rather than inside them: summing a per-line tax would add a rounding step per line and
    // let the printed tax drift from `subtotal × rate`.
    const taxed = priceAssemblyTax(priced.totalQuotedAmount, input.taxRateBps);
    if (!taxed.fits) {
      throw createError(400, 'This quote total is larger than a quote can hold', {
        code: 'ASSEMBLY_QUOTE_AMOUNT_TOO_LARGE',
      });
    }

    return {
      costBreakdown: priced.costBreakdown,
      subtotalAmount: taxed.subtotalAmount,
      taxRateBps: input.taxRateBps,
      taxAmount: taxed.taxAmount,
      totalAmount: taxed.totalAmount,
    };
  };

  /** A quote may be for FEWER boards than the project needs (a partial quote), but never MORE.
   *  Skipped when the project didn't record a board count (`projectBoards` null). */
  const assertBoardsWithinProject = (
    projectBoards: number | null,
    requested: number,
  ): void => {
    if (projectBoards !== null && requested > projectBoards) {
      throw createError(
        400,
        `Quote board count (${requested}) exceeds the project's board quantity (${projectBoards})`,
        { code: 'ASSEMBLY_QUOTE_BOARDS_EXCEEDED' },
      );
    }
  };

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
    const project = await repo.findProject(ctx.customerOrgId, ctx.projectId);
    if (!project) {
      throw createError(404, 'Project not found');
    }
    assertBoardsWithinProject(project.boardsCount, input.boardsCount);

    const quote = await repo.getOrCreateQuote(ctx.customerOrgId, ctx.projectId);

    // One offer per member — tell them to modify the existing one instead of adding a second.
    if (await repo.findOfferByMember(quote.id, ctx.membershipId)) {
      throw createError(
        409,
        'You already have a quote for this project; modify it instead',
        { code: 'ASSEMBLY_QUOTE_EXISTS' },
      );
    }

    // The backend prices the offer: it freezes each line's catalogue snapshots, marks the
    // landed cost up per UNIT, and derives the totals. Nothing priced is accepted from the
    // client.
    const priced = await priceOffer(input);

    const offer = await repo.insertOffer({
      assemblyQuoteId: quote.id,
      projectId: ctx.projectId,
      orgId: ctx.customerOrgId,
      quotedByOrgId: ctx.quotedByOrgId,
      quotedByMembershipId: ctx.membershipId,
      currency: input.currency,
      boardsCount: input.boardsCount,
      costBreakdown: priced.costBreakdown,
      // numeric(14,2) columns — already exact 2dp strings out of the pricing engine.
      subtotalAmount: priced.subtotalAmount,
      taxRateBps: priced.taxRateBps,
      taxAmount: priced.taxAmount,
      totalAmount: priced.totalAmount,
      note: input.note ?? null,
    });

    return toAssemblyQuoteOffer(offer);
  };

  /**
   * Set (tier 2) which of the caller org's team member offers is forwarded to the client, or
   * clear it. `offerId` non-null forwards/switches to that offer — which must belong to THIS
   * project and be authored by the caller's org (an org forwards only its own); `offerId` null
   * un-forwards. Upserts the org's single forwarded pick (`selected_offer_id`).
   */
  const setForwardedOffer = async (
    ctx: {
      customerOrgId: string;
      projectId: string;
      quotedByOrgId: string;
      membershipId: string;
    },
    input: SetForwardedOfferInput,
  ): Promise<AssemblyQuoteOrgSelection> => {
    if (!(await repo.findProject(ctx.customerOrgId, ctx.projectId))) {
      throw createError(404, 'Project not found');
    }

    // Accept-lock: if the customer has accepted this org's current selection, it can't be
    // switched or un-forwarded until they release it — otherwise the accepted quote would change
    // or vanish under them.
    const existing = await repo.findOrgSelectionByOrg(ctx.projectId, ctx.quotedByOrgId);
    if (existing && (await repo.isSelectionAccepted(existing.id))) {
      throw createError(
        409,
        'The customer has accepted this quote; it cannot be changed until they release it',
        { code: 'ASSEMBLY_QUOTE_ACCEPTED_LOCKED' },
      );
    }

    let assemblyQuoteId: string;
    let selectedOfferId: string | null;

    if (input.offerId === null) {
      // Un-forward: resolve the project's quote sheet (parent) and clear the pick.
      const quote = await repo.getOrCreateQuote(ctx.customerOrgId, ctx.projectId);
      assemblyQuoteId = quote.id;
      selectedOfferId = null;
    } else {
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
      assemblyQuoteId = offer.assemblyQuoteId;
      selectedOfferId = offer.id;
    }

    const selection = await repo.upsertOrgSelection({
      assemblyQuoteId,
      projectId: ctx.projectId,
      orgId: ctx.customerOrgId,
      quotedByOrgId: ctx.quotedByOrgId,
      selectedByMembershipId: ctx.membershipId,
      selectedOfferId,
    });

    return toAssemblyQuoteOrgSelection(selection);
  };

  /**
   * Resolve the customer org a vendor is quoting, GATED by the RFQ share: the project must have
   * been shared with this vendor AND the relationship still be active (404 if not shared, 403 if
   * revoked). Also returns the project's board count (needed to price/validate the offer).
   */
  const resolveVendorProject = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<{ customerOrgId: string; boardsCount: number | null }> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, vendorOrgId);
    // The gate proved the project is shared with this vendor; look it up for the board count.
    const project = await repo.findAssemblyProjectById(projectId);
    if (!project) throw createError(404, 'Project not found');
    return { customerOrgId, boardsCount: project.boardsCount };
  };

  /** Vendor entry point for adding an offer — the vendor org is the caller's own org. */
  const addOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: AddAssemblyQuoteInput,
  ): Promise<AssemblyQuoteOffer> => {
    // addOffer re-validates board count against the project via findProject.
    const { customerOrgId } = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);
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

  /** Vendor entry point for setting/clearing the forwarded offer. Forwarding an offer is the
   *  org's decision to SUBMIT its quote to the client, so it flips the RFQ recipient to
   *  `submitted`; un-forwarding (clearing) reverts it to `pending`. */
  const setForwardedOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: SetForwardedOfferInput,
  ): Promise<AssemblyQuoteOrgSelection> => {
    const { customerOrgId } = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);
    const selection = await setForwardedOffer(
      {
        customerOrgId,
        projectId: ctx.projectId,
        quotedByOrgId: ctx.vendorOrgId,
        membershipId: ctx.membershipId,
      },
      input,
    );

    // Forwarding = submitting to the client; clearing withdraws it.
    if (input.offerId === null) {
      await rfq.markPending(ctx.projectId, ctx.vendorOrgId);
    } else {
      await rfq.markSubmitted(ctx.projectId, ctx.vendorOrgId);
    }

    return selection;
  };

  /**
   * Update an existing offer — the member who AUTHORED it, or an org OWNER, may modify it; anyone
   * else gets 403. The offer must belong to this project + customer and to the caller's vendor
   * org (else 404, not revealing others' offers). Re-prices from the new lines. If the offer was
   * already forwarded, the selection points at the same offer id, so the forwarded quote reflects
   * the new pricing automatically.
   */
  const updateOfferAsVendor = async (
    ctx: {
      vendorOrgId: string;
      projectId: string;
      offerId: string;
      membershipId: string;
      role: RoleName;
    },
    input: AddAssemblyQuoteInput,
  ): Promise<AssemblyQuoteOffer> => {
    const { customerOrgId, boardsCount } = await resolveVendorProject(
      ctx.projectId,
      ctx.vendorOrgId,
    );

    const offer = await repo.findOffer(ctx.offerId);
    if (
      !offer ||
      offer.projectId !== ctx.projectId ||
      offer.orgId !== customerOrgId ||
      offer.quotedByOrgId !== ctx.vendorOrgId
    ) {
      throw createError(404, 'Offer not found for this project');
    }

    // The author may edit their own offer; an owner may edit any of the org's offers. Nobody else.
    const isAuthor = offer.quotedByMembershipId === ctx.membershipId;
    if (!isAuthor && ctx.role !== 'owner') {
      throw createError(403, 'Only the offer author or an org owner can modify it', {
        code: 'ASSEMBLY_QUOTE_NOT_AUTHOR',
      });
    }

    // Accept-lock: once the customer has accepted this offer, it can't be edited until they
    // release it (clear their selection). Keeps the accepted price/terms from shifting.
    if (await repo.isOfferAccepted(ctx.offerId)) {
      throw createError(
        409,
        'The customer has accepted this quote; it cannot be edited until they release it',
        { code: 'ASSEMBLY_QUOTE_ACCEPTED_LOCKED' },
      );
    }

    assertBoardsWithinProject(boardsCount, input.boardsCount);
    const priced = await priceOffer(input);
    const updated = await repo.updateOffer(ctx.offerId, {
      currency: input.currency,
      boardsCount: input.boardsCount,
      costBreakdown: priced.costBreakdown,
      subtotalAmount: priced.subtotalAmount,
      taxRateBps: priced.taxRateBps,
      taxAmount: priced.taxAmount,
      totalAmount: priced.totalAmount,
      note: input.note ?? null,
      updatedAt: new Date(),
    });
    return toAssemblyQuoteOffer(updated);
  };

  /**
   * List the vendor org's own offers on a project — every team member's quote plus the owner's,
   * scoped to the caller's org (never other orgs' offers) — with `forwardedOfferId` marking the
   * one currently sent to the client, so the owner can review and pick which to forward. 404 if
   * the project id doesn't resolve to an assembly project.
   */
  const listOffersAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<AssemblyQuoteList> => {
    await resolveVendorProject(ctx.projectId, ctx.vendorOrgId); // gate; the filter scopes by org
    const [offers, selection] = await Promise.all([
      repo.listOffersByOrg(ctx.projectId, ctx.vendorOrgId),
      repo.findOrgSelectionByOrg(ctx.projectId, ctx.vendorOrgId),
    ]);
    return {
      offers: offers.map(toAssemblyQuoteOfferWithMember),
      forwardedOfferId: selection?.selectedOfferId ?? null,
    };
  };

  /**
   * The CUSTOMER's compare list for a project: every quoting org's forwarded offer (one per
   * org), plus which selection they've already accepted (`acceptedSelectionId`). Scoped to the
   * customer's own org; 404 if the project isn't theirs. The vendor's internal author is not
   * exposed — only the quoting org + pricing.
   */
  const listForwardedOffers = async (
    customerOrgId: string,
    projectId: string,
  ): Promise<CustomerQuoteList> => {
    if (!(await repo.findProject(customerOrgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    const [rows, quote] = await Promise.all([
      repo.listForwardedOffers(customerOrgId, projectId),
      repo.findQuoteByProject(customerOrgId, projectId),
    ]);
    return {
      acceptedSelectionId: quote?.acceptedOrgSelectionId ?? null,
      quotes: rows.map(toCustomerForwardedQuote),
    };
  };

  /**
   * The customer accepts one forwarded quote — or clears the choice (tier 3). `selectionId`
   * non-null accepts that org selection (which must belong to THIS project + customer and carry
   * a forwarded offer); null un-selects. Sets `assembly_quotes.accepted_org_selection_id`, which
   * is what the assembly checkout charges.
   */
  const setAcceptedQuote = async (
    customerOrgId: string,
    projectId: string,
    input: SetAcceptedQuoteInput,
  ): Promise<AcceptedQuoteResult> => {
    if (!(await repo.findProject(customerOrgId, projectId))) {
      throw createError(404, 'Project not found');
    }

    // Un-select lock: once a PO is raised (a non-terminal PO/PI agreement exists), the accepted
    // offer is frozen — it can't be cleared or switched until the agreement goes terminal.
    if (await poPi.findActiveByProject(projectId)) {
      throw createError(
        409,
        'A PO/PI is in progress for this project; the accepted quote is locked',
        { code: 'PO_PI_ACTIVE' },
      );
    }

    if (input.selectionId === null) {
      // Clear: only if a quote sheet exists (nothing to clear otherwise).
      const quote = await repo.findQuoteByProject(customerOrgId, projectId);
      if (quote) await repo.setAcceptedSelection(quote.id, null);
      return { acceptedSelectionId: null };
    }

    const selection = await repo.findOrgSelectionById(input.selectionId);
    // Must be a selection of this project + customer — else 404 (don't reveal others').
    if (
      !selection ||
      selection.projectId !== projectId ||
      selection.orgId !== customerOrgId
    ) {
      throw createError(404, 'Quote selection not found for this project');
    }
    // Can't accept a selection an org has un-forwarded (no offer behind it).
    if (!selection.selectedOfferId) {
      throw createError(400, 'This selection has no forwarded offer to accept', {
        code: 'ASSEMBLY_SELECTION_EMPTY',
      });
    }

    await repo.setAcceptedSelection(selection.assemblyQuoteId, selection.id);
    return { acceptedSelectionId: selection.id };
  };

  return {
    addOffer,
    setForwardedOffer,
    addOfferAsVendor,
    setForwardedOfferAsVendor,
    updateOfferAsVendor,
    listOffersAsVendor,
    listForwardedOffers,
    setAcceptedQuote,
  };
};

export type AssemblyQuotesService = ReturnType<typeof createAssemblyQuotesService>;
