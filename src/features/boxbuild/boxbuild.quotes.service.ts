import createError from 'http-errors';
import type { Logger } from 'pino';
import type { BoxBuildQuoteLineRow } from '../../db/schema/index.js';
import {
  isBoxBuildRequirementsSubmitted,
  type BoxBuildLineKind,
  type RoleName,
} from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import type { BoxBuildPhaseReader } from './boxbuild.production.service.js';
import { lineKindsInScope } from './boxbuild.scope.js';
import {
  missingLineKinds,
  toBoxBuildCustomerQuote,
  toBoxBuildQuoteOffer,
} from './boxbuild.quotes.dto.js';
import {
  priceLine,
  priceSheet,
  type ResolvedCostLineInput,
} from './boxbuild.quotes.pricing.js';
import type {
  BoxBuildQuoteProject,
  BoxBuildQuotesRepository,
  OfferEditRules,
} from './boxbuild.quotes.repository.js';
import type {
  BoxBuildReviewsRepository,
  BoxBuildUnapprovedSectionRow,
} from './boxbuild.reviews.repository.js';
import type {
  BoxBuildCustomerQuoteList,
  BoxBuildQuoteList,
  BoxBuildQuoteOffer,
  CreateBoxBuildQuoteOfferInput,
  SaveBoxBuildQuoteLineInput,
  SetBoxBuildAcceptedQuoteInput,
  SetBoxBuildForwardedOfferInput,
  UpdateBoxBuildQuoteOfferInput,
} from './boxbuild.quotes.schema.js';

/** Who is editing which offer — what every edit of an existing offer needs. */
interface OfferEditContext {
  vendorOrgId: string;
  projectId: string;
  offerId: string;
  membershipId: string;
  role: RoleName;
}

/** Saved lines bucketed by offer, so several offers map from one lines query. */
const groupLinesByOffer = (
  lines: BoxBuildQuoteLineRow[],
): Map<string, BoxBuildQuoteLineRow[]> => {
  const byOffer = new Map<string, BoxBuildQuoteLineRow[]>();
  for (const line of lines) {
    const bucket = byOffer.get(line.offerId);
    if (bucket) bucket.push(line);
    else byOffer.set(line.offerId, [line]);
  }
  return byOffer;
};

/**
 * The customer's box build project a vendor is acting on, gated by the RFQ share: a project never
 * shared with the vendor is a 404 and a revoked relationship a 403 (`resolveInvitedVendor`). A
 * share of a project of any other kind is a 404 here too, since the share alone does not make it
 * a box build. Shared with the costing sheets, which sit behind the same gate.
 */
export const resolveQuotingProject = async (
  deps: {
    rfq: Pick<RfqService, 'resolveInvitedVendor'>;
    repo: Pick<BoxBuildQuotesRepository, 'findProject'>;
  },
  projectId: string,
  vendorOrgId: string,
): Promise<BoxBuildQuoteProject> => {
  const customerOrgId = await deps.rfq.resolveInvitedVendor(projectId, vendorOrgId);
  const project = await deps.repo.findProject(customerOrgId, projectId);
  if (!project) throw createError(404, 'Box build project not found');
  return project;
};

/** Pricing waits for the customer's submitted requirements: a quote against a form that is still
 *  being edited prices a spec the vendor cannot rely on. */
export const assertRequirementsSubmitted = (project: BoxBuildQuoteProject): void => {
  if (!isBoxBuildRequirementsSubmitted(project.phase)) {
    throw createError(
      409,
      'The customer has not submitted the requirements for this project yet',
      { code: 'BOXBUILD_REQUIREMENTS_NOT_SUBMITTED' },
    );
  }
};

/**
 * Box build quoting. Functions + DI.
 *
 * A vendor saves each category of its offer separately but forwards the offer whole: a box
 * build is accepted from one vendor as one sheet — one order, one seller — unlike component
 * sourcing, where a customer accepts line by line across vendors. The customer compares the
 * forwarded sheets and accepts one.
 *
 * Every vendor entry point goes through `rfq.resolveInvitedVendor`: a project never shared with
 * the vendor is a 404, and a revoked relationship a 403. The requirements behind a box build quote
 * are the customer's confidential IP, so a severed relationship ends access rather than leaving
 * it read-only the way chat history is. Customer entry points are scoped by the org in the path,
 * which owns the project.
 */
export const createBoxBuildQuotesService = (deps: {
  repo: BoxBuildQuotesRepository;
  /** Narrowed to the one read the approval gate needs: which sections this vendor still owes an
   *  approval on. Quoting a spec is only allowed once the vendor has signed off on all of it. */
  reviews: Pick<BoxBuildReviewsRepository, 'listUnapprovedSections'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  /** Once production has started the customer can no longer move the accept. */
  phases: Pick<BoxBuildPhaseReader, 'assertNotInProduction'>;
  log: Logger;
}) => {
  const { repo, reviews, rfq, phases, log } = deps;

  const resolveVendorProject = (projectId: string, vendorOrgId: string) =>
    resolveQuotingProject({ rfq, repo }, projectId, vendorOrgId);

  /** The customer's own box build project — 404 for another org's project or another kind. */
  const resolveCustomerProject = async (customerOrgId: string, projectId: string) => {
    const project = await repo.findProject(customerOrgId, projectId);
    if (!project) throw createError(404, 'Box build project not found');
    return project;
  };

  /**
   * The refusal every approval gate raises, shaped once so the forward path (which is handed its
   * rows by the repository, under the sheet lock) and the pre-write paths (which read them here)
   * cannot drift into wording the same failure two ways.
   *
   * `details.unapproved` names the sections rather than only counting them: "approve 3 sections"
   * is not something a vendor can act on without being told which three.
   */
  const requirementsNotApproved = (unapproved: BoxBuildUnapprovedSectionRow[]) =>
    createError(409, 'All Box Build project requirements must be approved.', {
      code: 'REQUIREMENTS_NOT_APPROVED',
      details: {
        unapproved: unapproved.map((row) => ({
          section: row.section,
          boardIndex: row.boardIndex,
          status: row.status ?? 'pending_review',
        })),
      },
    });

  /** The gate on the paths that read the verdicts themselves. The forward path does NOT use this:
   *  it must read inside its own transaction, under the sheet lock, so the repository hands the
   *  rows to `assertRequirementsApproved` instead. */
  const assertRequirementsApproved = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<void> => {
    const unapproved = await reviews.listUnapprovedSections(
      customerOrgId,
      projectId,
      vendorOrgId,
    );
    if (unapproved.length > 0) throw requirementsNotApproved(unapproved);
  };

  /** The offer being edited, IF the caller may edit it: 404 unless it is this vendor org's offer
   *  on this project, 403 unless the caller authored it or owns the org. */
  const resolveEditableOffer = async (ctx: OfferEditContext) => {
    const offer = await repo.findOwnOffer(ctx.offerId, ctx.projectId, ctx.vendorOrgId);
    if (!offer) {
      throw createError(404, 'Offer not found', { code: 'BOXBUILD_QUOTE_NOT_FOUND' });
    }
    const isAuthor = offer.quotedByMembershipId === ctx.membershipId;
    if (!isAuthor && ctx.role !== 'owner') {
      throw createError(403, 'Only the offer author or an org owner can modify it', {
        code: 'BOXBUILD_QUOTE_NOT_AUTHOR',
      });
    }
    return offer;
  };

  /**
   * The rules every edit of an offer runs under the offer's row lock, so a forward cannot land
   * between the check and the write.
   *
   * A forwarded offer is locked — the customer could otherwise accept a sheet that is half-way
   * through a revision — so the vendor withdraws, edits, and forwards again. An accepted offer
   * is locked outright. A sheet total too large for its column is a 400 here rather than a
   * numeric overflow from the database.
   */
  const editRules: OfferEditRules = {
    assertEditable: ({ forwarded, accepted }) => {
      if (accepted) {
        throw createError(
          409,
          'The customer has accepted this quote; it cannot be edited',
          {
            code: 'BOXBUILD_QUOTE_ACCEPTED_LOCKED',
          },
        );
      }
      if (forwarded) {
        throw createError(
          409,
          'This quote has been forwarded to the customer; withdraw it before editing',
          { code: 'BOXBUILD_QUOTE_FORWARDED' },
        );
      }
    },
    priceSheet: (lineTotals, taxRateBps) => {
      const totals = priceSheet(lineTotals, taxRateBps);
      if (!totals.fits) {
        throw createError(400, 'The quote total is larger than a quote can hold', {
          code: 'BOXBUILD_QUOTE_AMOUNT_TOO_LARGE',
        });
      }
      return {
        subtotalAmount: totals.subtotalAmount,
        taxAmount: totals.taxAmount,
        totalAmount: totals.totalAmount,
      };
    },
  };

  /** One offer in the list's shape, with its saved lines — what create and every edit return.
   *  `project` scopes `missingLineKinds` to the categories this project actually buys. */
  const loadOffer = async (
    offerId: string,
    project: BoxBuildQuoteProject,
  ): Promise<BoxBuildQuoteOffer> => {
    const [offer, lines] = await Promise.all([
      repo.findOfferWithMember(offerId),
      repo.listLinesByOfferIds([offerId]),
    ]);
    if (!offer) {
      throw createError(404, 'Offer not found', { code: 'BOXBUILD_QUOTE_NOT_FOUND' });
    }
    return toBoxBuildQuoteOffer(offer, lines, lineKindsInScope(project));
  };

  /** The org's offers on a project with their lines, and its forwarded pick — what the list and
   *  a forward return. Ungated: callers have already passed the RFQ gate. */
  const loadOfferList = async (
    project: BoxBuildQuoteProject,
    vendorOrgId: string,
  ): Promise<BoxBuildQuoteList> => {
    const projectId = project.id;
    const requiredKinds = lineKindsInScope(project);
    const [offers, selection] = await Promise.all([
      repo.listOffersByOrg(projectId, vendorOrgId),
      repo.findOrgSelectionByOrg(projectId, vendorOrgId),
    ]);
    // Scoped by the offers just read, which are already this (project, vendor org)'s own.
    const linesByOffer = groupLinesByOffer(
      await repo.listLinesByOfferIds(offers.map((offer) => offer.id)),
    );

    return {
      offers: offers.map((offer) =>
        toBoxBuildQuoteOffer(offer, linesByOffer.get(offer.id) ?? [], requiredKinds),
      ),
      forwardedOfferId: selection?.selectedOfferId ?? null,
    };
  };

  /** The customer's compare list with every forwarded sheet's lines, and the accepted forward —
   *  what the list and an accept return. Ungated: callers have already resolved the project. */
  const loadCustomerQuoteList = async (
    customerOrgId: string,
    projectId: string,
  ): Promise<BoxBuildCustomerQuoteList> => {
    const [rows, sheet] = await Promise.all([
      repo.listForwardedOffers(customerOrgId, projectId),
      repo.findSheet(customerOrgId, projectId),
    ]);
    // Scoped by the forwarded offers just read, which are already this customer project's.
    const linesByOffer = groupLinesByOffer(
      await repo.listLinesByOfferIds(rows.map((row) => row.id)),
    );

    return {
      quotes: rows.map((row) =>
        toBoxBuildCustomerQuote(row, linesByOffer.get(row.id) ?? []),
      ),
      acceptedSelectionId: sheet?.acceptedOrgSelectionId ?? null,
    };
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
    assertRequirementsSubmitted(project);

    // Pricing starts only once this vendor has signed off on every section: a quote built against
    // a spec it has not accepted is one it will have to redo after its own change request lands.
    await assertRequirementsApproved(project.orgId, project.id, ctx.vendorOrgId);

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

    return loadOffer(created.id, project);
  };

  /**
   * Edit the offer header — currency, tax rate, note — and re-derive the tax and total from the
   * categories already saved. Only the fields sent change. Same author-or-owner rule and the
   * same forwarded / accepted lock as saving a category.
   *
   * The basis (`totalUnits`, `boardsCount`) is not editable: it is the project's, copied at
   * create, not the vendor's to assert.
   */
  const updateOfferAsVendor = async (
    ctx: OfferEditContext,
    input: UpdateBoxBuildQuoteOfferInput,
  ): Promise<BoxBuildQuoteOffer> => {
    const project = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);
    const offer = await resolveEditableOffer(ctx);

    const updated = await repo.updateOffer(
      offer.id,
      { currency: input.currency, taxRateBps: input.taxRateBps, note: input.note },
      editRules,
    );
    if (!updated) {
      throw createError(404, 'Offer not found', { code: 'BOXBUILD_QUOTE_NOT_FOUND' });
    }

    log.info(
      { offerId: offer.id, projectId: ctx.projectId, fields: Object.keys(input) },
      'box build offer updated',
    );

    return loadOffer(offer.id, project);
  };

  /**
   * Turn each sub-line's `uomId` / `packagingId` into a frozen snapshot.
   *
   * Both catalogues are read in one query each, whatever the sub-line count. An id that does not
   * come back is either unknown or retired — the repository filters to active — and either way
   * the save is refused here, naming the offending id, rather than storing a snapshot the
   * catalogue would not recognise.
   */
  const resolveCostLineCatalogues = async (
    lines: SaveBoxBuildQuoteLineInput['costBreakdown'],
  ): Promise<ResolvedCostLineInput[] | null> => {
    if (!lines?.length) return null;

    const { uoms, packagings } = await repo.findCatalogueEntries(
      [...new Set(lines.map((l) => l.uomId))],
      [...new Set(lines.flatMap((l) => (l.packagingId ? [l.packagingId] : [])))],
    );

    return lines.map((line) => {
      const uom = uoms.get(line.uomId);
      if (!uom) {
        throw createError(
          400,
          `Unit of measure ${line.uomId} is unknown or no longer active`,
          {
            code: 'BOXBUILD_QUOTE_UOM_INVALID',
          },
        );
      }
      const packaging = line.packagingId ? packagings.get(line.packagingId) : null;
      if (line.packagingId && !packaging) {
        throw createError(
          400,
          `Packaging ${line.packagingId} is unknown or no longer active`,
          {
            code: 'BOXBUILD_QUOTE_PACKAGING_INVALID',
          },
        );
      }

      const { uomId: _uomId, packagingId: _packagingId, ...rest } = line;
      return { ...rest, uom, packaging: packaging ?? null };
    });
  };

  /**
   * Save one category of an offer, replacing whatever that category held, and re-derive the
   * offer's totals. Only the offer's author or an org owner may edit it, and not while it is
   * forwarded or accepted (see `editRules`).
   *
   * Amounts are derived, never accepted: the line from its working and margin, the sheet from
   * every saved line and its one tax rate. A figure too large for its column is a 400 here
   * rather than a numeric overflow from the database.
   */
  const saveLineAsVendor = async (
    ctx: OfferEditContext & { lineKind: BoxBuildLineKind },
    input: SaveBoxBuildQuoteLineInput,
  ): Promise<BoxBuildQuoteOffer> => {
    const project = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);

    // A sourcing project buys only its opened stages, so a price for any other category is a
    // line the customer never asked for — and one that would land in the total they are shown.
    if (!lineKindsInScope(project).includes(ctx.lineKind)) {
      throw createError(
        409,
        `"${ctx.lineKind}" is not a stage this sourcing project is buying`,
        { code: 'BOXBUILD_LINE_NOT_IN_SCOPE' },
      );
    }

    const offer = await resolveEditableOffer(ctx);

    // Resolve every UOM and packaging id ONCE for the whole category, then freeze the snapshots
    // onto the sub-lines. Done here rather than in `priceLine` because pricing is pure and must
    // not read the catalogues — and because this is where an unknown or retired entry is refused
    // with a sentence instead of surfacing later as a broken snapshot.
    const resolvedBreakdown = await resolveCostLineCatalogues(input.costBreakdown);

    const priced = priceLine({ costBreakdown: resolvedBreakdown });
    if (!priced.fits) {
      throw createError(400, "This category's total is larger than a quote can hold", {
        code: 'BOXBUILD_QUOTE_AMOUNT_TOO_LARGE',
      });
    }

    const saved = await repo.saveLine(
      {
        offerId: offer.id,
        lineKind: ctx.lineKind,
        totalSourcedCost: priced.totalSourcedCost,
        totalLandedCost: priced.totalLandedCost,
        totalMargin: priced.totalMargin,
        totalQuotedAmount: priced.totalQuotedAmount,
        costBreakdown: priced.costBreakdown,
        note: input.note,
      },
      editRules,
    );
    if (!saved) {
      throw createError(404, 'Offer not found', { code: 'BOXBUILD_QUOTE_NOT_FOUND' });
    }

    log.info(
      {
        offerId: offer.id,
        projectId: ctx.projectId,
        lineKind: ctx.lineKind,
        created: saved.created,
      },
      'box build quote line saved',
    );

    return loadOffer(offer.id, project);
  };

  /**
   * Forward one of the org's offers to the customer, switch the forward to another, or withdraw
   * it (`offerId: null`). An owner's decision — the route admits owners only.
   *
   * A box build is accepted as one sheet from one vendor, so only a complete offer can go: all
   * eight categories saved, a category saved at nothing counting as saved. Forwarding is the org
   * submitting its quote, so its RFQ status moves to `submitted` and the offer locks against
   * edits; withdrawing moves the status back to `pending` and unlocks it. Once the customer has
   * accepted the org's forward, it can be neither switched nor withdrawn.
   *
   * Returns the org's quote list, as GET does: a forward changes which offer the whole list
   * shows as forwarded, not one offer.
   */
  const setForwardedOfferAsVendor = async (
    ctx: { vendorOrgId: string; projectId: string; membershipId: string },
    input: SetBoxBuildForwardedOfferInput,
  ): Promise<BoxBuildQuoteList> => {
    const project = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);

    const result = await repo.setForwardedOffer(
      {
        projectId: project.id,
        customerOrgId: project.orgId,
        quotedByOrgId: ctx.vendorOrgId,
        membershipId: ctx.membershipId,
        offerId: input.offerId,
        recipientStatus: input.offerId === null ? 'pending' : 'submitted',
      },
      {
        assertChangeable: ({ accepted }) => {
          if (accepted) {
            throw createError(
              409,
              'The customer has accepted this quote; it cannot be switched or withdrawn',
              { code: 'BOXBUILD_QUOTE_ACCEPTED_LOCKED' },
            );
          }
        },
        assertForwardable: (savedLineKinds) => {
          const requiredKinds = lineKindsInScope(project);
          const missing = missingLineKinds(savedLineKinds, requiredKinds);
          if (missing.length > 0) {
            // `details.missing` rides on the http-error, as submit-requirements does, so the
            // client can point at the rows without parsing the sentence.
            throw createError(
              400,
              `Cannot forward — ${missing.length} of ${requiredKinds.length} categories not priced yet: ${missing.join(', ')}`,
              { code: 'BOXBUILD_QUOTE_INCOMPLETE', details: { missing } },
            );
          }
        },
        // The quote must not reach the customer until this org has approved every section it is
        // pricing — including sections whose spec moved after an earlier approval, which the
        // repository's read treats as unapproved. Only the FORWARD branch is gated; a withdraw
        // stays open, or an un-approved quote could never be taken back off the table.
        assertRequirementsApproved: (unapproved) => {
          if (unapproved.length > 0) throw requirementsNotApproved(unapproved);
        },
      },
    );
    if (!result) {
      throw createError(404, 'Offer not found', { code: 'BOXBUILD_QUOTE_NOT_FOUND' });
    }

    log.info(
      {
        projectId: project.id,
        vendorOrgId: ctx.vendorOrgId,
        offerId: input.offerId,
        previousOfferId: result.previousOfferId,
      },
      input.offerId === null ? 'box build offer withdrawn' : 'box build offer forwarded',
    );

    return loadOfferList(project, ctx.vendorOrgId);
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
    const project = await resolveVendorProject(ctx.projectId, ctx.vendorOrgId);
    return loadOfferList(project, ctx.vendorOrgId);
  };

  /**
   * The customer's compare list: every vendor org's forwarded sheet on their project, cheapest
   * first, with all eight categories, and which one they have accepted. A vendor that has
   * withdrawn drops out. Any member of the customer org may read it.
   */
  const listForwardedQuotesForCustomer = async (ctx: {
    customerOrgId: string;
    projectId: string;
  }): Promise<BoxBuildCustomerQuoteList> => {
    await resolveCustomerProject(ctx.customerOrgId, ctx.projectId);
    return loadCustomerQuoteList(ctx.customerOrgId, ctx.projectId);
  };

  /**
   * Accept one vendor org's forwarded quote — its `selectionId` from the compare list — or clear
   * the choice (`selectionId: null`). Accepting another forward moves the accept to it. An
   * owner's decision — the route admits owners only.
   *
   * A forward its vendor has since withdrawn has nothing to accept (400). Once accepted, the
   * vendor can neither edit, switch nor withdraw that quote. A PO/PI in progress freezes the
   * accept, clearing and switching alike (409), since the agreement was raised against it.
   *
   * Returns the compare list, as GET does.
   */
  const setAcceptedQuoteForCustomer = async (
    // `membershipId` names who accepted, for the notification the accept announces.
    ctx: { customerOrgId: string; projectId: string; membershipId: string },
    input: SetBoxBuildAcceptedQuoteInput,
  ): Promise<BoxBuildCustomerQuoteList> => {
    const project = await resolveCustomerProject(ctx.customerOrgId, ctx.projectId);
    await phases.assertNotInProduction(ctx.customerOrgId, project.id);

    const result = await repo.setAcceptedSelection(
      {
        projectId: project.id,
        customerOrgId: ctx.customerOrgId,
        selectionId: input.selectionId,
      },
      {
        // Evaluated inside the accept's transaction, under the project's commercial lock — the
        // lock issuing a PO takes too. Checked before the transaction instead (as assembly and
        // fab still do), a PO landing in between would be missed and the accept would move away
        // from the vendor it was just raised against.
        assertNotLocked: (hasActiveAgreement) => {
          if (hasActiveAgreement) {
            throw createError(
              409,
              'A PO/PI is in progress for this project; the accepted quote is locked',
              { code: 'PO_PI_ACTIVE' },
            );
          }
        },
        assertAcceptable: ({ selectedOfferId }) => {
          if (!selectedOfferId) {
            throw createError(
              400,
              'This vendor has withdrawn its quote; there is nothing to accept',
              { code: 'BOXBUILD_SELECTION_EMPTY' },
            );
          }
        },
      },
    );
    if (!result) {
      throw createError(404, 'Quote not found for this project', {
        code: 'BOXBUILD_SELECTION_NOT_FOUND',
      });
    }

    log.info(
      {
        projectId: project.id,
        customerOrgId: ctx.customerOrgId,
        selectionId: input.selectionId,
        previousSelectionId: result.previousSelectionId,
      },
      input.selectionId === null
        ? 'box build quote acceptance cleared'
        : 'box build quote accepted',
    );

    return loadCustomerQuoteList(ctx.customerOrgId, project.id);
  };

  return {
    createOfferAsVendor,
    updateOfferAsVendor,
    saveLineAsVendor,
    setForwardedOfferAsVendor,
    listOffersAsVendor,
    listForwardedQuotesForCustomer,
    setAcceptedQuoteForCustomer,
  };
};

export type BoxBuildQuotesService = ReturnType<typeof createBoxBuildQuotesService>;
