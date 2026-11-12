import createError from 'http-errors';
import type { Logger } from 'pino';
import type { AssemblyQuoteOfferRow } from '../../db/schema/index.js';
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
import type { CreateAssemblyProjectInput } from './assembly.schema.js';
import { priceGhpAssembly } from './providers/ghp/ghp.pricing.js';

/** The unit GHP's lines are priced in. Setup is one job and the rest is per board, both plain
 *  counts — the same catalogue unit fab's fetched board line uses. */
const GHP_UOM_CODE = 'uom-numbers';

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
  log: Logger;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'markSubmitted' | 'markPending'>;
  poPi: Pick<PoPiRepository, 'findActiveByProject'>;
  uoms: Pick<UomRepository, 'findActiveByIds' | 'findByCode'>;
  packagings: Pick<PackagingRepository, 'findActiveByIds'>;
}) => {
  const { repo, log, rfq, poPi, uoms, packagings } = deps;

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
      // setForwardedOffer has already proved the offer exists and is this vendor's.
      const offer = await repo.findOffer(input.offerId);
      if (offer) await mirrorForwardedOffer(offer);
    }

    return selection;
  };

  // --- Mirrors (a sourcing copy's forwarded quotes, on the customer's original) ---

  /**
   * Called whenever an offer is forwarded. When the project it was forwarded on is elecbits'
   * sourcing copy, write it onto the customer's ORIGINAL project as an elecbits offer with no
   * author, pointing back at the vendor's offer — the same bridge fab builds for JLCPCB.
   *
   * GHP's instant price is also forwarded to the customer straight away, because that is the
   * price they were promised on create. A vendor's own price is mirrored as 'offline_vendor'
   * and waits for elecbits to choose it. The vendor's note is not copied: a mirror's note is
   * what the customer reads, and the vendor wrote theirs to elecbits.
   *
   * Never throws. The forward that triggered it has already happened, so a failure here is
   * elecbits' to notice in the logs, not the vendor's to be told about.
   */
  const mirrorForwardedOffer = async (offer: AssemblyQuoteOfferRow): Promise<void> => {
    const logCtx = { copyProjectId: offer.projectId, sourceQuoteOfferId: offer.id };
    try {
      const link = await repo.findCopyOrigin(offer.projectId);
      if (!link) return; // an ordinary project, not a sourcing copy

      // Mirrored once, on the first forward, and never rewritten: from then on it is elecbits'
      // offer, which it may have priced up or the customer may have accepted.
      const existing = await repo.findMirrorOffer(offer.id);
      if (existing) {
        log.info(
          { ...logCtx, mirrorOfferId: existing.id },
          'forwarded assembly quote already mirrored; leaving the mirror as it is',
        );
        return;
      }

      const isApiPrice = offer.source !== 'vendor' && offer.source !== 'offline_vendor';
      const quote = await repo.getOrCreateQuote(link.originOrgId, link.originProjectId);
      const mirror = await repo.insertMirrorOffer({
        assemblyQuoteId: quote.id,
        projectId: link.originProjectId,
        orgId: link.originOrgId,
        // The copy's owner is the seller on the original — elecbits, by construction of the copy.
        quotedByOrgId: link.copyOrgId,
        quotedByMembershipId: null, // nobody authored it; it was carried over
        /*
         * Always 'offline_vendor', never the upstream factory. The customer's mapper does not
         * publish `source` today, so unlike fabrication nothing is leaking — but the row would
         * say 'ghp' and the whole disclosure would then be one DTO line away. `isApiPrice` is
         * read off the UPSTREAM offer, so auto-forwarding is unaffected, and
         * `sourceQuoteOfferId` still records where the price came from.
         */
        source: 'offline_vendor',
        sourceQuoteOfferId: offer.id,
        currency: offer.currency,
        boardsCount: offer.boardsCount,
        costBreakdown: offer.costBreakdown,
        subtotalAmount: offer.subtotalAmount,
        taxRateBps: offer.taxRateBps,
        taxAmount: offer.taxAmount,
        totalAmount: offer.totalAmount,
        note: null,
      });
      if (!mirror) return; // a concurrent forward mirrored it first; that one carries on
      log.info(
        { ...logCtx, mirrorOfferId: mirror.id, originProjectId: link.originProjectId },
        'forwarded assembly quote mirrored onto the origin project',
      );

      if (!isApiPrice) return;

      // The same accept-lock as a manual forward: elecbits' current pick, once accepted, stays.
      const selection = await repo.findOrgSelectionByOrg(
        link.originProjectId,
        link.copyOrgId,
      );
      if (selection && (await repo.isSelectionAccepted(selection.id))) {
        log.warn(
          { ...logCtx, originProjectId: link.originProjectId },
          "customer has accepted elecbits' current quote; mirror stored but not forwarded",
        );
        return;
      }
      await repo.upsertOrgSelection({
        assemblyQuoteId: quote.id,
        projectId: link.originProjectId,
        orgId: link.originOrgId,
        quotedByOrgId: link.copyOrgId,
        selectedByMembershipId: null, // automated forward, not a person
        selectedOfferId: mirror.id,
      });
      await rfq.markSubmitted(link.originProjectId, link.copyOrgId);
      log.info(
        { ...logCtx, mirrorOfferId: mirror.id, originProjectId: link.originProjectId },
        'mirrored GHP quote forwarded to the customer',
      );
    } catch (err) {
      log.error({ ...logCtx, err }, 'mirroring a forwarded assembly quote failed');
    }
  };

  /**
   * Price a freshly-created project at GHP's rate card and store it as GHP's offer, then
   * forward it and mirror it to the customer. Assembly create runs it on elecbits' sourcing copy
   * with GHP as the quoting org; `orgId` is the copy's OWNER, which keys the quote sheet.
   *
   * Best-effort and outside any transaction, like fab's API quote: a project the rate card
   * cannot price is still a valid project, which a vendor then quotes by hand. Never throws.
   */
  const quoteProjectByGhp = async (
    input: CreateAssemblyProjectInput,
    ctx: { orgId: string; projectId: string; quotedByOrgId: string },
  ): Promise<void> => {
    const logCtx = { projectId: ctx.projectId, quotedByOrgId: ctx.quotedByOrgId };
    try {
      const result = priceGhpAssembly(input);
      if (!result.ok) {
        log.info(
          { ...logCtx, reason: result.reason },
          'GHP could not price this project',
        );
        return;
      }

      const uomRow = await uoms.findByCode(GHP_UOM_CODE);
      if (!uomRow) {
        // The catalogue is seeded, so this is a broken deployment rather than a bad project.
        log.error({ ...logCtx, uomCode: GHP_UOM_CODE }, 'GHP quote unit is missing');
        return;
      }
      const uom = {
        id: uomRow.id,
        code: uomRow.code,
        name: uomRow.name,
        symbol: uomRow.symbol,
        category: uomRow.category,
      };

      // Margin and tax are zero, as on fab's API offer: both are elecbits' to set on the mirror.
      const priced = priceAssemblyOffer(
        result.lines.map((line) => ({
          uom,
          packaging: null,
          label: line.label,
          quantity: line.quantity,
          sourcedUnitCost: line.unitCost,
          marginBps: 0,
          taxCode: null,
          amortization: line.amortization,
        })),
      );
      const taxed = priceAssemblyTax(priced.totalQuotedAmount, 0);
      if (!priced.isPositive || !priced.fits || !taxed.fits) {
        log.warn(
          { ...logCtx, total: priced.totalQuotedAmount },
          'GHP quote total is out of range; not stored',
        );
        return;
      }

      const quote = await repo.getOrCreateQuote(ctx.orgId, ctx.projectId);
      const offer = await repo.insertApiOffer({
        assemblyQuoteId: quote.id,
        projectId: ctx.projectId,
        orgId: ctx.orgId,
        quotedByOrgId: ctx.quotedByOrgId,
        source: 'ghp',
        currency: 'INR',
        boardsCount: result.boardsCount,
        costBreakdown: priced.costBreakdown,
        subtotalAmount: taxed.subtotalAmount,
        taxRateBps: 0,
        taxAmount: taxed.taxAmount,
        totalAmount: taxed.totalAmount,
        note: null,
      });
      if (!offer) {
        log.info(logCtx, 'GHP quote already stored for this project');
        return;
      }

      // Auto-forward, so the price reaches elecbits' customer side as GHP's submitted quote.
      await repo.upsertOrgSelection({
        assemblyQuoteId: quote.id,
        projectId: ctx.projectId,
        orgId: ctx.orgId,
        quotedByOrgId: ctx.quotedByOrgId,
        selectedByMembershipId: null, // automated forward, not a person
        selectedOfferId: offer.id,
      });
      await rfq.markSubmitted(ctx.projectId, ctx.quotedByOrgId);
      log.info(
        { ...logCtx, offerId: offer.id, total: offer.totalAmount },
        'GHP quote stored and forwarded',
      );

      await mirrorForwardedOffer(offer);
    } catch (err) {
      log.error({ ...logCtx, err }, 'GHP assembly quoting failed');
    }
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
   *
   * `isAccepted` says the CUSTOMER took that forward — the same field, and the same meaning, as
   * component sourcing's vendor grid carries per line. It was missing on this tree, so the
   * screens inferred it from the RFQ recipient's status on another endpoint, which held only
   * because an org forwards exactly one offer. Costs one extra read, and only when something is
   * actually forwarded.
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
    const forwardedOfferId = selection?.selectedOfferId ?? null;
    return {
      offers: offers.map(toAssemblyQuoteOfferWithMember),
      forwardedOfferId,
      isAccepted: forwardedOfferId ? await repo.isOfferAccepted(forwardedOfferId) : false,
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
    // `membershipId` is unused here; it is the acting customer the accept notification names.
    { orgId: customerOrgId }: { orgId: string; membershipId: string },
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
    quoteProjectByGhp,
  };
};

export type AssemblyQuotesService = ReturnType<typeof createAssemblyQuotesService>;
