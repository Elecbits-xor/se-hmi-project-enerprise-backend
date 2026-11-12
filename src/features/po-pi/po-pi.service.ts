import createError from 'http-errors';
import type { OrgTermsKind } from '../../shared/constants/constants.js';
import type { OrgTermsRepository } from '../org-terms/index.js';
import {
  assertAddressComplete,
  assertBillingProfileComplete,
} from './po-pi.completeness.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { BillingRepository } from '../billing/billing.repository.js';
import type { BoxBuildPhaseReader } from '../boxbuild/boxbuild.production.service.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { toPoPiAgreement, toPoPiListItem } from './po-pi.dto.js';
import type { PoPiDocumentKind } from './po-pi.document.js';
import type { PoPiDocumentService } from './po-pi.document.service.js';
import type { AcceptedQuoteResolver } from './po-pi.quote-source.js';
import type { PoPiRepository } from './po-pi.repository.js';
import { poPiActiveConflictReason } from './po-pi.util.js';
import type {
  AcceptedQuoteView,
  IssuePiInput,
  IssuePoInput,
  PiResponseInput,
  PoPiAgreement,
  PoPiAgreementList,
  PoPiList,
  PoPiGeneratedDocument,
  PoPiListQuery,
  PoResponseInput,
} from './po-pi.schema.js';

/**
 * PO→PI approval business logic — the state machine, its gates, and the LIVE rendering of the
 * accepted offer (see docs/po-pi-approval-flow.md). Every mutating transition is a
 * status-precondition UPDATE in the repo; the service resolves access + the current accepted
 * offer, then fires the transition and maps a 0-row result to `409 PO_PI_STALE`.
 */
export const createPoPiService = (deps: {
  repo: PoPiRepository;
  projects: ProjectsRepository;
  /** Per-kind accepted-offer resolvers (total over ProjectType; `null` = kind not supported). */
  acceptedOffer: Record<ProjectType, AcceptedQuoteResolver | null>;
  billing: Pick<
    BillingRepository,
    'findBillingProfile' | 'findShippingAddress' | 'findShipFromAddress'
  >;
  orgTerms: Pick<OrgTermsRepository, 'findById'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  /** A box build whose production has started is frozen for the customer, PO/PI included. */
  boxbuildPhases: Pick<BoxBuildPhaseReader, 'assertNotInProduction'>;
  /** Generating, storing and presigning the PO/PI PDFs. */
  documents: PoPiDocumentService;
}) => {
  const {
    repo,
    projects,
    acceptedOffer,
    billing,
    rfq,
    orgTerms,
    boxbuildPhases,
    documents,
  } = deps;

  /** The box build production lock on a customer write. Other kinds have no such lock. */
  const assertCustomerMayChange = async (
    orgId: string,
    projectId: string,
    kind: ProjectType,
  ): Promise<void> => {
    if (kind === 'boxbuild') await boxbuildPhases.assertNotInProduction(orgId, projectId);
  };

  /** Resolve a customer's project + kind, restricted to the kinds the PO/PI flow supports — which
   *  is exactly the kinds with a (non-null) accepted-offer resolver. 404 if not the caller's; 400
   *  for an unsupported kind (component-sourcing). */
  const resolveCustomerProject = async (
    orgId: string,
    projectId: string,
  ): Promise<ProjectType> => {
    const project = await projects.findByIdWithType(orgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    if (!acceptedOffer[project.type]) {
      throw createError(400, 'PO/PI is not supported for this project kind', {
        code: 'PO_PI_UNSUPPORTED_KIND',
      });
    }
    return project.type;
  };

  /** THIS VENDOR's accepted quote as a light view, read LIVE from the quote tables (never copied
   *  onto the agreement, so it always reflects what is currently accepted). Null when the vendor
   *  holds nothing accepted, or the kind is unsupported.
   *
   *  Asking per vendor rather than asking and then filtering is what lets a project have several
   *  accepted vendors at once, and is also what stops a terminal agreement rendering with a rival
   *  vendor's price. Dispatched through the resolver registry — no per-kind branching here. */
  const quoteForVendor = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
    kind: ProjectType,
  ): Promise<AcceptedQuoteView | null> => {
    const resolver = acceptedOffer[kind];
    return resolver ? resolver.forVendor(customerOrgId, projectId, vendorOrgId) : null;
  };

  /** The kind's own precondition on this vendor COMMITTING — a no-op for every kind that doesn't
   *  define one, so gating a kind is opt-in and the service stays free of `if (kind === …)`.
   *  Box build uses it to refuse until the vendor has approved every requirement section. */
  const assertVendorMayCommit = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
    kind: ProjectType,
  ): Promise<void> => {
    await acceptedOffer[kind]?.assertVendorMayCommit?.(
      customerOrgId,
      projectId,
      vendorOrgId,
    );
  };

  /** Re-read the agreement (with vendor name) + the matching live quote and shape the response —
   *  used after every transition so the returned view reflects the new state. */
  const render = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
    kind: ProjectType,
  ): Promise<PoPiAgreement> => {
    const row = await repo.findRenderableByProjectVendor(projectId, vendorOrgId);
    if (!row) throw createError(404, 'Agreement not found');
    return toPoPiAgreement(
      row,
      await quoteForVendor(customerOrgId, projectId, vendorOrgId, kind),
    );
  };

  // --- Customer side --------------------------------------------------------

  /** Issue the PO for a project — auto-generated from the accepted quote, to that quote's vendor.
   *  Requires an accepted quote and no other active agreement.
   *
   *  The caller NAMES the vendor; it is never inferred from whatever is accepted at that instant.
   *  Inferring it silently raises a formal PO to a vendor the customer may not have chosen if
   *  their acceptance changed since the page loaded (docs/23 §14). */
  const issuePo = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    input: IssuePoInput,
  ): Promise<PoPiAgreement> => {
    const kind = await resolveCustomerProject(ctx.orgId, projectId);
    await assertCustomerMayChange(ctx.orgId, projectId, kind);
    const { vendorOrgId } = input;

    // The buyer's billing identity + shipping — validated to belong to the customer and FROZEN onto
    // the agreement, since a PO is a formal document. Buyer tax id comes from the billing profile;
    // place of supply is the SHIPPING state — for goods, GST place of supply is where they're
    // delivered, not where the buyer is billed.
    const profile = await billing.findBillingProfile(ctx.orgId, input.billingProfileId);
    if (!profile) {
      throw createError(404, 'Billing profile not found', {
        code: 'PO_PI_BILLING_PROFILE_NOT_FOUND',
      });
    }
    const shipping = await billing.findShippingAddress(
      ctx.orgId,
      input.shippingAddressId,
    );
    if (!shipping) {
      throw createError(404, 'Shipping address not found', {
        code: 'PO_PI_SHIPPING_ADDRESS_NOT_FOUND',
      });
    }

    // Both have to be complete enough to PRINT (note 52 §3, D6). A PO issued against a profile
    // holding nothing but a legal name is a tax document with no GSTIN on it, and `placeOfSupply`
    // below would silently take null from an address with no state code.
    assertBillingProfileComplete(profile, {
      code: 'PO_PI_BILLING_PROFILE_INCOMPLETE',
      message: 'That billing profile is missing fields the PO has to print',
    });
    assertAddressComplete(shipping, {
      code: 'PO_PI_SHIPPING_ADDRESS_INCOMPLETE',
      message: 'That shipping address is missing fields the PO has to print',
    });

    // The buyer's terms — its OWN `purchase` set, named by id. Scoped by org and kind inside the
    // lookup, so a customer naming its sales terms simply finds nothing.
    const terms = await resolveTerms(orgTerms, ctx.orgId, 'purchase', input.buyerTermsId);

    await repo.issuePo(
      {
        projectId,
        customerOrgId: ctx.orgId,
        vendorOrgId,
        membershipId: ctx.membershipId,
        billingSnapshot: { ...profile },
        shippingSnapshot: { ...shipping },
        placeOfSupply: shipping.stateCode ?? null,
        buyerTaxId: profile.taxId ?? null,
        buyerTaxIdType: profile.taxIdType ?? null,
        buyerTermsSnapshot: terms,
        // Null rather than undefined: the repository writes the column either way, so a PO
        // raised without a date states that it has none.
        requiredDeliveryDate: input.requiredDeliveryDate ?? null,
      },
      {
        // Both run under the project's commercial lock (see the repository), so an accept that
        // moves away from this vendor, or a second PO to it, cannot land between them and the
        // write. The lock is released only at commit, so these reads see the other side's write
        // even though they go through the request's connection rather than the transaction's.
        assertIssuable: async () => {
          // Validating the named vendor and reading its quote are the same query: a vendor with
          // nothing accepted resolves to null, which is exactly the case to refuse.
          const quote = await quoteForVendor(ctx.orgId, projectId, vendorOrgId, kind);
          if (!quote) {
            throw createError(
              409,
              'This vendor has no accepted quote on this project to raise a PO against',
              { code: 'PO_PI_NO_ACCEPTED_QUOTE' },
            );
          }

          // One live agreement per (project, VENDOR) — this vendor's PO can't be raised while
          // their last one is still in flight. The message names the stage it's at (awaiting the
          // vendor, PI issued, …).
          //
          // Scoped to the vendor, not the project: a project sourced from several vendors needs an
          // agreement each, and `uq_po_pi_project_vendor` is already keyed that way. Asking whether
          // the PROJECT had any live agreement blocked a PO for vendor B because vendor A had one,
          // which defeats multi-vendor sourcing entirely (docs/23 §17).
          const active = await repo.findActiveByProjectVendor(projectId, vendorOrgId);
          if (active) {
            throw createError(409, poPiActiveConflictReason(active.status), {
              code: 'PO_PI_ALREADY_ACTIVE',
            });
          }
        },
      },
    );
    return render(ctx.orgId, projectId, vendorOrgId, kind);
  };

  /** Every PO/PI agreement on a project (customer view), each with its own vendor's live quote.
   *
   *  Empty rather than 404 when none has been raised: a component-sourcing project carries one
   *  agreement per vendor the customer accepted from, so "has this project got an agreement" is a
   *  count, and a collection with no members is an ordinary state rather than a missing resource. */
  const getForCustomer = async (
    customerOrgId: string,
    projectId: string,
  ): Promise<PoPiAgreementList> => {
    const kind = await resolveCustomerProject(customerOrgId, projectId);
    const rows = await repo.findRenderableByProject(customerOrgId, projectId);
    // One quote read per agreement — each names a different vendor, so they cannot share a query.
    const agreements = await Promise.all(
      rows.map(async (row) =>
        toPoPiAgreement(
          row,
          await quoteForVendor(customerOrgId, projectId, row.vendorOrgId, kind),
        ),
      ),
    );
    /*
     * The project's kind and, on a sourcing project, its BOM kind. The readers need both to
     * name what they are listing, and no property of an individual line can say it.
     *
     * One extra read, and only here: the detail and document paths resolve the same two facts
     * from `findProjectHeader`, which they were already calling for the project's name.
     */
    const { bomType } = await repo.findProjectHeader(projectId);
    return { agreements, projectType: kind, bomType };
  };

  /**
   * The customer's download of one agreement's PO or PI.
   *
   * The vendor is named rather than discovered, exactly as `respondToPi` names it and for the
   * same reason: a project carries one agreement per vendor, so "the" agreement does not exist
   * and picking an arbitrary one would hand the customer another vendor's paper.
   *
   * The gate is `resolveCustomerProject` — the project must be theirs and of a kind the flow
   * supports — which is the same gate the detail endpoint passes through.
   */
  const getDocumentForCustomer = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    vendorOrgId: string,
    kind: PoPiDocumentKind,
  ): Promise<PoPiGeneratedDocument> => {
    const projectType = await resolveCustomerProject(ctx.orgId, projectId);
    return documents.ensureDocument({
      projectId,
      vendorOrgId,
      kind,
      projectType,
      membershipId: ctx.membershipId,
    });
  };

  /**
   * The vendor's download of its own agreement's PO or PI.
   *
   * No vendor parameter: the caller IS the vendor, and `resolveInvitedVendor` is what proves it
   * still holds the RFQ. Deliberately NOT gated on `assertVendorMayCommit` — reading the paper
   * is not committing to it, and a box build vendor who has not finished approving sections must
   * still be able to see the PO it is being asked to accept.
   */
  const getDocumentForVendor = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    kind: PoPiDocumentKind,
  ): Promise<PoPiGeneratedDocument> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    const projectType = await projectKind(customerOrgId, projectId);
    return documents.ensureDocument({
      projectId,
      vendorOrgId: ctx.vendorOrgId,
      kind,
      projectType,
      membershipId: ctx.membershipId,
    });
  };

  /** Customer accepts or rejects ONE VENDOR's PI. Accept → `pi_accepted` (deal set, checkout
   *  enabled); reject → `pi_rejected` (with a required reason).
   *
   *  The response names the vendor because a project can carry one agreement per vendor. Reading
   *  "the" active agreement picked an arbitrary one, so a customer looking at vendor B's PI could
   *  accept vendor A's — unlocking payment on a basket they never agreed to (docs/23 §17). */
  const respondToPi = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    input: PiResponseInput,
  ): Promise<PoPiAgreement> => {
    const kind = await resolveCustomerProject(ctx.orgId, projectId);
    await assertCustomerMayChange(ctx.orgId, projectId, kind);
    const active = await repo.findActiveByProjectVendor(projectId, input.vendorOrgId);
    if (!active) throw createError(404, 'No PO/PI from this vendor awaiting a response');

    if (input.action === 'accept') {
      // Defended: the project's accepted offer must still be this vendor's (can't normally change
      // — un-select is locked — but the render is live, so verify rather than trust).
      const quote = await quoteForVendor(ctx.orgId, projectId, active.vendorOrgId, kind);
      if (!quote) {
        throw createError(409, 'The accepted offer for this project has changed', {
          code: 'PO_PI_OFFER_CHANGED',
        });
      }
      const updated = await repo.acceptPi(active.id, ctx.membershipId);
      if (!updated) throw stale();
    } else {
      const updated = await repo.rejectPi(
        active.id,
        ctx.membershipId,
        input.rejectionNote!,
      );
      if (!updated) throw stale();
    }
    return render(ctx.orgId, projectId, active.vendorOrgId, kind);
  };

  /** The customer's paginated list of all their PO/PI agreements across projects. */
  const listForCustomer = async (
    orgId: string,
    query: PoPiListQuery,
  ): Promise<PoPiList> => {
    const { rows, total } = await repo.listForCustomer(orgId, {
      status: query.status,
      type: query.type,
      search: query.search || undefined,
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: rows.map(toPoPiListItem),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  // --- Vendor side ----------------------------------------------------------

  /** One agreement's detail for the vendor it was sent to (gated by the RFQ share). */
  const getForVendor = async (
    vendorOrgId: string,
    projectId: string,
  ): Promise<PoPiAgreement> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, vendorOrgId);
    const row = await repo.findRenderableByProjectVendor(projectId, vendorOrgId);
    if (!row) throw createError(404, 'No PO/PI for this project');
    const kind = await projectKind(customerOrgId, projectId);
    await assertVendorMayCommit(customerOrgId, projectId, vendorOrgId, kind);
    return toPoPiAgreement(
      row,
      await quoteForVendor(customerOrgId, projectId, vendorOrgId, kind),
    );
  };

  /** Vendor accepts or rejects the PO (`po_issued`). */
  const respondToPo = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    input: PoResponseInput,
  ): Promise<PoPiAgreement> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    const row = await repo.findByProjectVendor(projectId, ctx.vendorOrgId);
    if (!row) throw createError(404, 'No PO for this project');

    // Accepting commits the vendor, so the kind's precondition runs first. REJECTING does not:
    // it is the only exit from `po_issued`, and a live agreement freezes the customer too (no new
    // PO, no switching the accepted quote, no section edits, no checkout). Gating it would leave
    // an un-approved vendor unable to accept OR reject, with both sides stuck for good.
    const kind = await projectKind(customerOrgId, projectId);
    if (input.action === 'accept') {
      await assertVendorMayCommit(customerOrgId, projectId, ctx.vendorOrgId, kind);
    }

    const updated =
      input.action === 'accept'
        ? await repo.acceptPo(row.id, ctx.membershipId)
        : await repo.rejectPo(row.id, ctx.membershipId, input.rejectionNote!);
    if (!updated) throw stale();

    return render(customerOrgId, projectId, ctx.vendorOrgId, kind);
  };

  /** Vendor issues the PI (`po_accepted → pi_issued`), freezing the SELLER tax identity from the
   *  vendor's chosen billing profile. */
  const issuePi = async (
    ctx: { vendorOrgId: string; membershipId: string },
    projectId: string,
    input: IssuePiInput,
  ): Promise<PoPiAgreement> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    const row = await repo.findByProjectVendor(projectId, ctx.vendorOrgId);
    if (!row) throw createError(404, 'No PO for this project');

    // Issuing the PI is the vendor's formal invoice — the strongest commitment on its side — so
    // the kind's precondition runs again here rather than being trusted from the PO acceptance:
    // a verdict can move in the window between the two.
    const kind = await projectKind(customerOrgId, projectId);
    await assertVendorMayCommit(customerOrgId, projectId, ctx.vendorOrgId, kind);

    /**
     * The seller's half of the document, and the mirror of what the buyer supplied at PO-issue:
     * the vendor's OWN billing profile and the address the goods leave from, both scoped to the
     * vendor org so one vendor cannot issue a PI under another's identity.
     *
     * The whole profile is frozen now, not just its tax id. Until this the PI read the number off
     * the profile and discarded the rest, so the document could not say who the seller was — a
     * PO/PI pair naming only one of its two parties.
     */
    const profile = await billing.findBillingProfile(
      ctx.vendorOrgId,
      input.billingProfileId,
    );
    if (!profile) {
      throw createError(404, 'Billing profile not found', {
        code: 'PO_PI_BILLING_PROFILE_NOT_FOUND',
      });
    }

    const shipFrom = await billing.findShipFromAddress(
      ctx.vendorOrgId,
      input.shipFromAddressId,
    );
    if (!shipFrom) {
      throw createError(404, 'Ship-from address not found', {
        code: 'PO_PI_SHIP_FROM_ADDRESS_NOT_FOUND',
      });
    }

    assertBillingProfileComplete(profile, {
      code: 'PO_PI_BILLING_PROFILE_INCOMPLETE',
      message: 'That billing profile is missing fields the PI has to print',
    });
    assertAddressComplete(shipFrom, {
      code: 'PO_PI_SHIP_FROM_ADDRESS_INCOMPLETE',
      message: 'That ship-from address is missing fields the PI has to print',
    });

    // The seller's terms — its own `sales` set.
    const terms = await resolveTerms(
      orgTerms,
      ctx.vendorOrgId,
      'sales',
      input.sellerTermsId,
    );

    const updated = await repo.issuePi({
      id: row.id,
      membershipId: ctx.membershipId,
      sellerTaxId: profile.taxId ?? null,
      sellerTaxIdType: profile.taxIdType ?? null,
      sellerBillingSnapshot: { ...profile },
      sellerShipFromSnapshot: { ...shipFrom },
      sellerTermsSnapshot: terms,
      committedDeliveryDate: input.committedDeliveryDate ?? null,
    });
    if (!updated) throw stale();

    return render(customerOrgId, projectId, ctx.vendorOrgId, kind);
  };

  /** The vendor's paginated inbox of POs sent to it. */
  const listForVendor = async (
    vendorOrgId: string,
    query: PoPiListQuery,
  ): Promise<PoPiList> => {
    const { rows, total } = await repo.listForVendor(vendorOrgId, {
      status: query.status,
      type: query.type,
      search: query.search || undefined,
      sort: query.sort,
      limit: query.limit,
      offset: query.offset,
    });
    return {
      items: rows.map(toPoPiListItem),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /** Resolve a project's kind on the vendor path — the gate already proved access, so this is a
   *  plain kind lookup scoped to the customer that owns the project. */
  const projectKind = async (
    customerOrgId: string,
    projectId: string,
  ): Promise<ProjectType> => {
    const project = await projects.findByIdWithType(customerOrgId, projectId);
    if (!project) throw createError(404, 'Project not found');
    return project.type;
  };

  const stale = () =>
    createError(409, 'This PO/PI is no longer awaiting that action', {
      code: 'PO_PI_STALE',
    });

  return {
    issuePo,
    getForCustomer,
    getDocumentForCustomer,
    getDocumentForVendor,
    respondToPi,
    listForCustomer,
    getForVendor,
    respondToPo,
    issuePi,
    listForVendor,
  };
};

/**
 * Turn a terms id into the row to freeze — `buyerTermsId` on the PO, `sellerTermsId` on the PI.
 *
 * The id is REQUIRED by both schemas, so an absent one never reaches here; what this guards is an
 * id that does not resolve. The lookup is scoped by org AND kind, so another org's set, or this
 * org's other kind, is a 404 rather than a document printed under terms never meant for it.
 *
 * There is deliberately no fallback to the org's default. Preselecting it belongs to the form,
 * the way `defaultShipTo` prefills an address the client still sends explicitly — a server-side
 * fallback would let wording nobody chose reach a signed document.
 */
const resolveTerms = async (
  repo: Pick<OrgTermsRepository, 'findById'>,
  orgId: string,
  kind: OrgTermsKind,
  termsId: string,
): Promise<Record<string, unknown>> => {
  const terms = await repo.findById(orgId, kind, termsId);
  if (!terms) {
    throw createError(404, 'Terms not found', { code: 'PO_PI_TERMS_NOT_FOUND' });
  }
  return { ...terms };
};

export type PoPiService = ReturnType<typeof createPoPiService>;
