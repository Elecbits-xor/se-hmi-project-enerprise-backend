import createError from 'http-errors';
import type { Logger } from 'pino';
import type { RoleName } from '../../shared/constants/constants.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import type { CreateFabProjectInput } from './fab-schemas/index.js';
import type { FabQuoteFailureReason } from './fab.constants.js';
import {
  toCustomerFabForwardedQuote,
  toFabQuoteOffer,
  toFabQuoteOfferWithMember,
  toFabQuoteOrgSelection,
} from './fab.quote.dto.js';
import type { FabQuoteOfferRow, FabQuoteRepository } from './fab.quote.repository.js';
import {
  priceFabOfferLines,
  priceFabTax,
  type ResolvedFabCostLineInput,
} from './fab.quotes.pricing.js';
import type {
  AcceptedFabQuoteResult,
  AddFabQuoteInput,
  CustomerFabQuoteList,
  FabQuoteList,
  FabQuoteOffer,
  FabQuoteOrgSelection,
  SetFabAcceptedQuoteInput,
  SetFabForwardedOfferInput,
} from './fab.quotes.schema.js';
import type { ProviderAdjustment } from '../../db/schema/index.js';
import type { PackagingRepository } from '../packaging/packaging.repository.js';
import type { UomRepository } from '../uom/uom.repository.js';
import type { FabQuoteProvider } from './providers/index.js';
import { fabQuoteProviders } from './providers/index.js';

/** The unit a fetched bare-board line is priced in. A board is a countable thing, so the
 *  catalogue's plain count unit is the honest answer — and it is the one every other service's
 *  legacy rows were mapped onto, so the four trees stay comparable. */
const BOARDS_UOM_CODE = 'uom-numbers';

export const createFabQuoteService = (deps: {
  repo: FabQuoteRepository;
  log: Logger;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'markSubmitted' | 'markPending'>;
  poPi: Pick<PoPiRepository, 'findActiveByProject'>;
  uoms: Pick<UomRepository, 'findActiveByIds' | 'findByCode'>;
  packagings: Pick<PackagingRepository, 'findActiveByIds'>;
}) => {
  const { repo, log, rfq, poPi, uoms, packagings } = deps;

  // --- Vendor-submitted offers (assembly-quote pattern) ---------------------

  /** Resolve the customer org a vendor is quoting, GATED by the RFQ share: the project must
   *  have been shared with this vendor AND the relationship still be active (404 if not shared,
   *  403 if revoked). Returns the customer org id. */
  const resolveVendorProject = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<string> => rfq.resolveInvitedVendor(projectId, vendorOrgId);

  /**
   * Turn each line's `uomId` / `packagingId` into a frozen snapshot.
   *
   * Both catalogues are read in one query each, whatever the line count. An id that does not
   * come back is either unknown or retired — the repositories filter to active — and either way
   * the save is refused here, naming the offending id, rather than storing a snapshot the
   * catalogue would not recognise.
   */
  const resolveCostLineCatalogues = async (
    lines: AddFabQuoteInput['costBreakdown'],
  ): Promise<ResolvedFabCostLineInput[]> => {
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
          { code: 'FAB_QUOTE_UOM_INVALID' },
        );
      }
      const packaging = line.packagingId ? packagingById.get(line.packagingId) : null;
      if (line.packagingId && !packaging) {
        throw createError(
          400,
          `Packaging ${line.packagingId} is unknown or no longer active`,
          {
            code: 'FAB_QUOTE_PACKAGING_INVALID',
          },
        );
      }

      const { uomId: _uomId, packagingId: _packagingId, ...rest } = line;
      return { ...rest, uom, packaging: packaging ?? null };
    });
  };

  /**
   * Resolve the catalogues, run the MCMA chain per line, then tax the offer once.
   *
   * Shared by add + update so both price the same way — the one thing about this pair that must
   * never diverge. Returns the offer's columns in the shapes they are stored in.
   */
  const priceFabOffer = async (input: AddFabQuoteInput) => {
    const resolved = await resolveCostLineCatalogues(input.costBreakdown);
    const priced = priceFabOfferLines(resolved);

    // An offer that comes to nothing is a mis-typed offer, not a free one: the customer can
    // accept it and checkout would then charge zero.
    if (!priced.isPositive) {
      throw createError(400, 'Quote total must be a positive amount', {
        code: 'FAB_QUOTE_BAD_TOTAL',
      });
    }

    const taxed = priceFabTax(priced.totalQuotedAmount, input.taxRateBps);
    if (!priced.fits || !taxed.fits) {
      throw createError(400, 'This quote total is larger than a quote can hold', {
        code: 'FAB_QUOTE_AMOUNT_TOO_LARGE',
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

  // --- API-fetched offers (elecbits, at project create) ---------------------

  /**
   * One provider's turn in an API quote run: fetch, then persist EITHER a priced offer
   * (attributed to elecbits) OR an attempt row recording why there was none. Returns the
   * inserted offer so the run can pick the cheapest to auto-forward, or `null` on any failure.
   * Its own try/catch so `Promise.allSettled` never lets one provider break the batch.
   */
  const storeProviderQuote = async (
    provider: FabQuoteProvider,
    input: CreateFabProjectInput,
    ctx: {
      fabQuoteId: string;
      projectId: string;
      customerOrgId: string;
      elecbitsOrgId: string;
    },
  ): Promise<FabQuoteOfferRow | null> => {
    const recordFailure = (
      reason: FabQuoteFailureReason,
      requestParams: unknown,
      response: unknown,
      adjustments?: ProviderAdjustment[],
    ) =>
      repo.insertAttempt({
        fabQuoteId: ctx.fabQuoteId,
        projectId: ctx.projectId,
        orgId: ctx.customerOrgId,
        source: provider.source,
        reason,
        requestParams: requestParams ?? null,
        response: response ?? null,
        // Recorded on a failure too: the substitutions are often the context for why the
        // provider then refused.
        providerAdjustments: adjustments ?? null,
      });

    try {
      const result = await provider.fetchQuote(input);
      if (!result.ok) {
        // Warn, not error: a provider that cannot price a spec is an ordinary outcome, and
        // the project was still created. But it must be VISIBLE — without this, a provider
        // refusing every board looks exactly like a provider nobody is using, and the only
        // record is a row someone has to think to query. `response` carries the vendor's
        // own code and message, so the reason reads out of the log line.
        log.warn(
          {
            source: provider.source,
            projectId: ctx.projectId,
            reason: result.reason,
            response: result.response,
          },
          'fab API quote produced no price',
        );
        await recordFailure(
          result.reason,
          result.requestParams,
          result.response,
          result.adjustments,
        );
        return null;
      }

      /*
       * ONE line: the boards. A fetched price is a single supply — the whole run of bare boards
       * at one unit price — so it is one line, not the eight named fields the keyed breakdown
       * used to carry.
       *
       * Everything except the board price and DHL freight is ZERO, exactly as the margin was
       * before: the duty block and the markup are Elecbits' to set, and the server has no
       * business assuming a tariff or a margin on the customer's behalf. A fetched offer is a
       * raw board price until someone prices it.
       *
       * Stored in the provider's native currency (USD for JLC), like BOM keeps a distributor
       * offer in its own. The uplifts are applied in that same currency — converting is a
       * separate decision taken at order time.
       *
       * The freight JLC returns is for the whole shipment, so it is divided across the run to
       * become a per-unit figure the MCMA chain can add. A zero quantity would divide by zero.
       */
      const boardsUom = await uoms.findByCode(BOARDS_UOM_CODE);
      if (!boardsUom) {
        // The catalogue is seeded, so this is a broken deployment rather than a bad board.
        // Recorded as a failure so the run is visible, not swallowed.
        await recordFailure(
          'server_error',
          result.requestParams,
          { source: 'service', error: `the ${BOARDS_UOM_CODE} unit is missing` },
          result.adjustments,
        );
        return null;
      }

      const boards = input.pcbQuantity > 0 ? input.pcbQuantity : 1;
      const perUnit = (whole: number) => (whole / boards).toFixed(2);

      const priced = await priceFabOffer({
        currency: result.currency as AddFabQuoteInput['currency'],
        taxRateBps: 0,
        costBreakdown: [
          {
            uomId: boardsUom.id,
            packagingId: null,
            label: `Bare boards — ${provider.source}`,
            quantity: boards,
            sourcedUnitCost: perUnit(result.priceWithoutFreight),
            freight: perUnit(result.freight),
            insurance: '0',
            basicCustomsDutyPct: 0,
            socialWelfareSurchargePct: 0,
            inland: '0',
            marginBps: 0,
            taxCode: null,
            amortization: false,
          },
        ],
      });

      return await repo.insertOffer({
        fabQuoteId: ctx.fabQuoteId,
        projectId: ctx.projectId,
        orgId: ctx.customerOrgId,
        quotedByOrgId: ctx.elecbitsOrgId,
        quotedByMembershipId: null, // API-fetched, not authored by a person
        source: provider.source,
        requestParams: result.requestParams,
        response: result.response,
        // What JLC could not take as configured. Empty means this price is for exactly the
        // board the customer specified; anything in it means a near neighbour, and the vendor
        // sheet says so before anyone forwards it.
        providerAdjustments: result.adjustments,
        currency: result.currency, // the provider's native currency (USD for JLC)
        costBreakdown: priced.costBreakdown,
        subtotalAmount: priced.subtotalAmount,
        taxRateBps: priced.taxRateBps,
        taxAmount: priced.taxAmount,
        totalAmount: priced.totalAmount,
        note: null,
      });
    } catch (err) {
      // fetchQuote is contracted not to throw, but a bug or an insert error shouldn't lose
      // the whole run — record what we can as a server_error and move on.
      log.error(
        { err, source: provider.source, projectId: ctx.projectId },
        'fab API quote store failed',
      );
      await recordFailure('server_error', null, null).catch(() => undefined);
      return null;
    }
  };

  /**
   * Fetch API quotes for a freshly-created project and persist them — best-effort, so the
   * customer sees provider prices instantly on create. Runs OUTSIDE the create transaction:
   * a slow or failing provider can't roll back the project. API prices are attributed to the
   * platform vendor (elecbits) by default; every provider we ask lands as either an offer or
   * a recorded failure. Never throws.
   */
  const quoteProjectByApi = async (
    input: CreateFabProjectInput,
    ctx: { orgId: string; projectId: string },
  ): Promise<void> => {
    try {
      const providers = fabQuoteProviders.filter((p) => p.isConfigured());
      if (providers.length === 0) {
        log.info(
          { projectId: ctx.projectId },
          'no fab quote providers configured; skipping API quotes',
        );
        return;
      }

      // API offers must belong to an org; elecbits is that default vendor. If it isn't
      // seeded (a bare dev DB), skip rather than attribute a price to no one.
      const elecbitsOrgId = await repo.findElecbitsOrgId();
      if (!elecbitsOrgId) {
        log.warn(
          { projectId: ctx.projectId },
          'elecbits org not seeded; skipping API quotes',
        );
        return;
      }

      const quote = await repo.getOrCreateQuote(ctx.orgId, ctx.projectId);
      const settled = await Promise.allSettled(
        providers.map((provider) =>
          storeProviderQuote(provider, input, {
            fabQuoteId: quote.id,
            projectId: ctx.projectId,
            customerOrgId: ctx.orgId,
            elecbitsOrgId,
          }),
        ),
      );

      // The priced offers this run produced (a provider that failed returns null).
      const offers = settled.flatMap((r) =>
        r.status === 'fulfilled' && r.value ? [r.value] : [],
      );
      if (offers.length === 0) {
        // Nothing priced — leave elecbits' recipient at `pending`; a human there can still quote.
        return;
      }

      // Auto-forward the CHEAPEST API offer from elecbits, so the customer sees a quote instantly
      // and can accept it or not. One forwarded pick per org — the cheapest by total.
      const cheapest = offers.reduce((a, b) =>
        Number(b.totalAmount) < Number(a.totalAmount) ? b : a,
      );
      await repo.upsertOrgSelection({
        fabQuoteId: quote.id,
        projectId: ctx.projectId,
        orgId: ctx.orgId,
        quotedByOrgId: elecbitsOrgId,
        selectedByMembershipId: null, // automated forward, not a person
        selectedOfferId: cheapest.id,
      });
      // Elecbits has now submitted a quote on this project (pending -> submitted).
      await rfq.markSubmitted(ctx.projectId, elecbitsOrgId);
    } catch (err) {
      // Belt-and-braces: the setup above (provider list, elecbits lookup, sheet get-or-create)
      // must not bubble into the create response either.
      log.error({ err, projectId: ctx.projectId }, 'API fab quoting failed');
    }
  };

  /**
   * Add the caller's offer to a project's fab quote (source = 'vendor'). The project has already
   * been resolved by the vendor entry point, so this just get-or-creates the sheet, guards the
   * one-offer-per-member rule, prices, and inserts. One offer per member — a second is a 409.
   */
  const addOffer = async (
    ctx: {
      customerOrgId: string;
      projectId: string;
      quotedByOrgId: string;
      membershipId: string;
    },
    input: AddFabQuoteInput,
  ): Promise<FabQuoteOffer> => {
    const quote = await repo.getOrCreateQuote(ctx.customerOrgId, ctx.projectId);

    if (await repo.findOfferByMember(quote.id, ctx.membershipId)) {
      throw createError(
        409,
        'You already have a quote for this project; modify it instead',
        { code: 'FAB_QUOTE_EXISTS' },
      );
    }

    const priced = await priceFabOffer(input);
    const offer = await repo.insertOffer({
      fabQuoteId: quote.id,
      projectId: ctx.projectId,
      orgId: ctx.customerOrgId,
      quotedByOrgId: ctx.quotedByOrgId,
      quotedByMembershipId: ctx.membershipId,
      source: 'vendor',
      currency: input.currency,
      costBreakdown: priced.costBreakdown,
      // numeric(14,2) columns — already exact 2dp strings out of the pricing engine.
      subtotalAmount: priced.subtotalAmount,
      taxRateBps: priced.taxRateBps,
      taxAmount: priced.taxAmount,
      totalAmount: priced.totalAmount,
      note: input.note ?? null,
    });

    return toFabQuoteOffer(offer);
  };

  /** Vendor entry point — the vendor org is the caller's own; the customer comes from the
   *  project id it was given. */
  const addOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: AddFabQuoteInput,
  ): Promise<FabQuoteOffer> => {
    const customerOrgId = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);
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

  /**
   * Update an existing offer — the member who AUTHORED it, or an org OWNER, may modify it; anyone
   * else gets 403. Owner rights also cover API-fetched offers (authored by no person, membership
   * null), which the owner edits to add margin/fees. The offer must belong to this project +
   * customer and to the caller's vendor org (else 404). Once the customer has accepted it, it's
   * locked (409). Re-prices from the new breakdown.
   */
  const updateOfferAsVendor = async (
    ctx: {
      vendorOrgId: string;
      projectId: string;
      offerId: string;
      membershipId: string;
      role: RoleName;
    },
    input: AddFabQuoteInput,
  ): Promise<FabQuoteOffer> => {
    const customerOrgId = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);

    const offer = await repo.findOffer(ctx.offerId);
    if (
      !offer ||
      offer.projectId !== ctx.projectId ||
      offer.orgId !== customerOrgId ||
      offer.quotedByOrgId !== ctx.vendorOrgId
    ) {
      throw createError(404, 'Offer not found for this project');
    }

    // The author may edit their own offer; an owner may edit any of the org's offers (including
    // API-fetched ones, which have no author). Nobody else.
    const isAuthor = offer.quotedByMembershipId === ctx.membershipId;
    if (!isAuthor && ctx.role !== 'owner') {
      throw createError(403, 'Only the offer author or an org owner can modify it', {
        code: 'FAB_QUOTE_NOT_AUTHOR',
      });
    }

    // Accept-lock: once the customer has accepted this offer, it can't be edited until released.
    if (await repo.isOfferAccepted(ctx.offerId)) {
      throw createError(
        409,
        'The customer has accepted this quote; it cannot be edited until they release it',
        { code: 'FAB_QUOTE_ACCEPTED_LOCKED' },
      );
    }

    const priced = await priceFabOffer(input);
    const updated = await repo.updateOffer(ctx.offerId, {
      currency: input.currency,
      costBreakdown: priced.costBreakdown,
      subtotalAmount: priced.subtotalAmount,
      taxRateBps: priced.taxRateBps,
      taxAmount: priced.taxAmount,
      totalAmount: priced.totalAmount,
      note: input.note ?? null,
      updatedAt: new Date(),
    });
    return toFabQuoteOffer(updated);
  };

  /**
   * List the vendor org's own offers on a project — every team member's quote plus the owner's,
   * scoped to the caller's org — with `forwardedOfferId` marking the one currently sent to the
   * client, so the owner can review and pick which to forward. 404 if the project doesn't exist.
   */
  const listOffersAsVendor = async (ctx: {
    vendorOrgId: string;
    projectId: string;
  }): Promise<FabQuoteList> => {
    await resolveVendorProject(ctx.projectId, ctx.vendorOrgId); // gate; the filter scopes by org
    const [offers, selection] = await Promise.all([
      repo.listOffersByOrg(ctx.projectId, ctx.vendorOrgId),
      repo.findOrgSelectionByOrg(ctx.projectId, ctx.vendorOrgId),
    ]);
    return {
      offers: offers.map(toFabQuoteOfferWithMember),
      forwardedOfferId: selection?.selectedOfferId ?? null,
    };
  };

  /**
   * Set (tier 2) which of the caller org's team offers is forwarded to the client, or clear it.
   * `offerId` non-null forwards/switches to that offer (must belong to this project + be authored
   * by the caller's org); `offerId` null un-forwards. Locked once the customer has accepted this
   * org's selection (409). Upserts the org's single forwarded pick.
   */
  const setForwardedOffer = async (
    ctx: {
      customerOrgId: string;
      projectId: string;
      quotedByOrgId: string;
      membershipId: string;
    },
    input: SetFabForwardedOfferInput,
  ): Promise<FabQuoteOrgSelection> => {
    if (!(await repo.findProject(ctx.customerOrgId, ctx.projectId))) {
      throw createError(404, 'Project not found');
    }

    // Accept-lock: if the customer has accepted this org's current selection, it can't be
    // switched or un-forwarded until they release it.
    const existing = await repo.findOrgSelectionByOrg(ctx.projectId, ctx.quotedByOrgId);
    if (existing && (await repo.isSelectionAccepted(existing.id))) {
      throw createError(
        409,
        'The customer has accepted this quote; it cannot be changed until they release it',
        { code: 'FAB_QUOTE_ACCEPTED_LOCKED' },
      );
    }

    let fabQuoteId: string;
    let selectedOfferId: string | null;

    if (input.offerId === null) {
      const quote = await repo.getOrCreateQuote(ctx.customerOrgId, ctx.projectId);
      fabQuoteId = quote.id;
      selectedOfferId = null;
    } else {
      const offer = await repo.findOffer(input.offerId);
      if (
        !offer ||
        offer.projectId !== ctx.projectId ||
        offer.orgId !== ctx.customerOrgId ||
        offer.quotedByOrgId !== ctx.quotedByOrgId
      ) {
        throw createError(404, 'Offer not found for this project');
      }
      fabQuoteId = offer.fabQuoteId;
      selectedOfferId = offer.id;
    }

    const selection = await repo.upsertOrgSelection({
      fabQuoteId,
      projectId: ctx.projectId,
      orgId: ctx.customerOrgId,
      quotedByOrgId: ctx.quotedByOrgId,
      selectedByMembershipId: ctx.membershipId,
      selectedOfferId,
    });

    return toFabQuoteOrgSelection(selection);
  };

  /** Vendor entry point for setting/clearing the forwarded offer. Forwarding an offer is the
   *  org's decision to SUBMIT its quote to the client, so it flips the RFQ recipient to
   *  `submitted`; un-forwarding (clearing) reverts it to `pending`. */
  const setForwardedOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: SetFabForwardedOfferInput,
  ): Promise<FabQuoteOrgSelection> => {
    const customerOrgId = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);
    const selection = await setForwardedOffer(
      {
        customerOrgId,
        projectId: ctx.projectId,
        quotedByOrgId: ctx.vendorOrgId,
        membershipId: ctx.membershipId,
      },
      input,
    );

    // Forwarding = submitting to the client; clearing withdraws it. Reflect that on the RFQ
    // recipient status (the customer's inbox / the org's own inbox view).
    if (input.offerId === null) {
      await rfq.markPending(ctx.projectId, ctx.vendorOrgId);
    } else {
      await rfq.markSubmitted(ctx.projectId, ctx.vendorOrgId);
    }

    return selection;
  };

  /**
   * The CUSTOMER's compare list for a project: every quoting org's forwarded offer (one per
   * org), plus which selection they've already accepted. Scoped to the customer's own org; 404
   * if the project isn't theirs. The vendor's internal author is not exposed.
   */
  const listForwardedOffers = async (
    customerOrgId: string,
    projectId: string,
  ): Promise<CustomerFabQuoteList> => {
    if (!(await repo.findProject(customerOrgId, projectId))) {
      throw createError(404, 'Project not found');
    }
    const [rows, quote] = await Promise.all([
      repo.listForwardedOffers(customerOrgId, projectId),
      repo.findQuoteByProject(customerOrgId, projectId),
    ]);
    return {
      acceptedSelectionId: quote?.acceptedOrgSelectionId ?? null,
      quotes: rows.map(toCustomerFabForwardedQuote),
    };
  };

  /**
   * The customer accepts one forwarded quote — or clears the choice (tier 3). `selectionId`
   * non-null accepts that org selection (which must belong to THIS project + customer and carry
   * a forwarded offer); null un-selects. Sets `fab_quotes.accepted_org_selection_id`.
   */
  const setAcceptedQuote = async (
    customerOrgId: string,
    projectId: string,
    input: SetFabAcceptedQuoteInput,
  ): Promise<AcceptedFabQuoteResult> => {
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
      const quote = await repo.findQuoteByProject(customerOrgId, projectId);
      if (quote) await repo.setAcceptedSelection(quote.id, null);
      return { acceptedSelectionId: null };
    }

    const selection = await repo.findOrgSelectionById(input.selectionId);
    if (
      !selection ||
      selection.projectId !== projectId ||
      selection.orgId !== customerOrgId
    ) {
      throw createError(404, 'Quote selection not found for this project');
    }
    if (!selection.selectedOfferId) {
      throw createError(400, 'This selection has no forwarded offer to accept', {
        code: 'FAB_SELECTION_EMPTY',
      });
    }

    await repo.setAcceptedSelection(selection.fabQuoteId, selection.id);
    return { acceptedSelectionId: selection.id };
  };

  return {
    addOffer,
    addOfferAsVendor,
    updateOfferAsVendor,
    setForwardedOfferAsVendor,
    listOffersAsVendor,
    listForwardedOffers,
    setAcceptedQuote,
    quoteProjectByApi,
  };
};

export type FabQuoteService = ReturnType<typeof createFabQuoteService>;
