import createError from 'http-errors';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { BillingRepository } from '../billing/billing.repository.js';
import type { ProjectsRepository } from '../projects/projects.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { toPoPiAgreement, toPoPiListItem } from './po-pi.dto.js';
import type { AcceptedOfferResolver } from './po-pi.quote-source.js';
import type { PoPiRepository } from './po-pi.repository.js';
import { poPiActiveConflictReason } from './po-pi.util.js';
import type {
  AcceptedQuoteView,
  IssuePiInput,
  IssuePoInput,
  PiResponseInput,
  PoPiAgreement,
  PoPiList,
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
  acceptedOffer: Record<ProjectType, AcceptedOfferResolver | null>;
  billing: Pick<BillingRepository, 'findBillingProfile' | 'findShippingAddress'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
}) => {
  const { repo, projects, acceptedOffer, billing, rfq } = deps;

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

  /** The project's currently-accepted offer as a light view, read LIVE from the quote sheet
   *  (never copied onto the agreement). Null when nothing is accepted or the kind is unsupported.
   *  Dispatched through the resolver registry — no per-kind branching here. */
  const resolveQuote = async (
    customerOrgId: string,
    projectId: string,
    kind: ProjectType,
  ): Promise<AcceptedQuoteView | null> => {
    const resolver = acceptedOffer[kind];
    return resolver ? resolver(customerOrgId, projectId) : null;
  };

  /** The live quote to show on an agreement — but ONLY if the project's currently-accepted offer
   *  is still this agreement's vendor. A terminal (rejected) agreement can outlive its acceptance
   *  (the customer moved to another vendor), so blindly attaching "whatever is accepted now" would
   *  render vendor A's rejected agreement with vendor B's price. Null when it no longer matches. */
  const quoteForVendor = async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
    kind: ProjectType,
  ): Promise<AcceptedQuoteView | null> => {
    const quote = await resolveQuote(customerOrgId, projectId, kind);
    return quote && quote.vendorOrgId === vendorOrgId ? quote : null;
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

  /** Issue the PO for a project — auto-generated from the currently-accepted offer, to that
   *  offer's vendor. Requires an accepted offer and no other active agreement. */
  const issuePo = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    input: IssuePoInput,
  ): Promise<PoPiAgreement> => {
    const kind = await resolveCustomerProject(ctx.orgId, projectId);

    const quote = await resolveQuote(ctx.orgId, projectId, kind);
    if (!quote) {
      throw createError(409, 'This project has no accepted quote to raise a PO against', {
        code: 'PO_PI_NO_ACCEPTED_QUOTE',
      });
    }

    // Single active agreement per project — a PO can't be raised while one is in flight. The
    // message names the stage it's at (awaiting the vendor, PI issued, …).
    const active = await repo.findActiveByProject(projectId);
    if (active) {
      throw createError(409, poPiActiveConflictReason(active.status), {
        code: 'PO_PI_ALREADY_ACTIVE',
      });
    }

    // The buyer's billing identity + shipping — validated to belong to the customer and FROZEN onto
    // the agreement, since a PO is a formal document. Buyer tax id comes from the billing profile;
    // place of supply is the SHIPPING state — for goods, GST place of supply is where they're
    // delivered, not where the buyer is billed.
    const profile = await billing.findBillingProfile(ctx.orgId, input.billingProfileId);
    if (!profile) throw createError(404, 'Billing profile not found');
    const shipping = await billing.findShippingAddress(
      ctx.orgId,
      input.shippingAddressId,
    );
    if (!shipping) throw createError(404, 'Shipping address not found');

    await repo.issuePo({
      projectId,
      customerOrgId: ctx.orgId,
      vendorOrgId: quote.vendorOrgId,
      membershipId: ctx.membershipId,
      billingSnapshot: { ...profile },
      shippingSnapshot: { ...shipping },
      placeOfSupply: shipping.stateCode ?? null,
      buyerTaxId: profile.taxId ?? null,
      buyerTaxIdType: profile.taxIdType ?? null,
    });
    return render(ctx.orgId, projectId, quote.vendorOrgId, kind);
  };

  /** The project's current PO/PI agreement (customer view). 404 if none has ever been raised. */
  const getForCustomer = async (
    orgId: string,
    projectId: string,
  ): Promise<PoPiAgreement> => {
    const kind = await resolveCustomerProject(orgId, projectId);
    const row = await repo.findLatestRenderableByProject(orgId, projectId);
    if (!row) throw createError(404, 'No PO/PI for this project');
    return toPoPiAgreement(
      row,
      await quoteForVendor(orgId, projectId, row.vendorOrgId, kind),
    );
  };

  /** Customer accepts or rejects the PI. Accept → `pi_accepted` (deal set, checkout enabled);
   *  reject → `pi_rejected` (with a required reason). */
  const respondToPi = async (
    ctx: { orgId: string; membershipId: string },
    projectId: string,
    input: PiResponseInput,
  ): Promise<PoPiAgreement> => {
    const kind = await resolveCustomerProject(ctx.orgId, projectId);
    const active = await repo.findActiveByProject(projectId);
    if (!active) throw createError(404, 'No PO/PI awaiting a response');

    if (input.action === 'accept') {
      // Defended: the project's accepted offer must still be this vendor's (can't normally change
      // — un-select is locked — but the render is live, so verify rather than trust).
      const quote = await resolveQuote(ctx.orgId, projectId, kind);
      if (!quote || quote.vendorOrgId !== active.vendorOrgId) {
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

    const updated =
      input.action === 'accept'
        ? await repo.acceptPo(row.id, ctx.membershipId)
        : await repo.rejectPo(row.id, ctx.membershipId, input.rejectionNote!);
    if (!updated) throw stale();

    const kind = await projectKind(customerOrgId, projectId);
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

    // The seller's tax identity comes from the vendor's OWN billing profile (scoped to the vendor
    // org), frozen onto the agreement as the seller side of the PI.
    const profile = await billing.findBillingProfile(
      ctx.vendorOrgId,
      input.billingProfileId,
    );
    if (!profile) throw createError(404, 'Billing profile not found');

    const updated = await repo.issuePi({
      id: row.id,
      membershipId: ctx.membershipId,
      sellerTaxId: profile.taxId ?? null,
      sellerTaxIdType: profile.taxIdType ?? null,
    });
    if (!updated) throw stale();

    const kind = await projectKind(customerOrgId, projectId);
    return render(customerOrgId, projectId, ctx.vendorOrgId, kind);
  };

  /** The vendor's paginated inbox of POs sent to it. */
  const listForVendor = async (
    vendorOrgId: string,
    query: PoPiListQuery,
  ): Promise<PoPiList> => {
    const { rows, total } = await repo.listForVendor(vendorOrgId, {
      status: query.status,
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
    respondToPi,
    listForCustomer,
    getForVendor,
    respondToPo,
    issuePi,
    listForVendor,
  };
};

export type PoPiService = ReturnType<typeof createPoPiService>;
