import type { DbClient } from '../../db/client.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import { createAssemblyQuotesRepository } from '../assembly/assembly.quotes.repository.js';
import { createFabQuoteRepository } from '../fab/fab.quote.repository.js';
import type { AcceptedQuoteView } from './po-pi.schema.js';

/**
 * Resolving a project's ACCEPTED offer is the one kind-specific thing the PO/PI flow needs, so it
 * lives behind a registry — the same seam as `buildProjectSources` / `buildProjectDetailFetchers`
 * — instead of an `if (kind === …)` in the service.
 *
 * `RESOLVER_FACTORIES` is a TOTAL mapped type over `ProjectType`: adding a project kind fails to
 * compile until it is listed here. A kind with no single-accepted-vendor model maps to `null`
 * (component-sourcing), so **membership with a non-null resolver IS the set of kinds the PO/PI flow
 * supports** — the service reads that, never a hardcoded kind check.
 */

/** Resolve a project's accepted offer (customer-scoped) as the light view the PO/PI renders. */
export type AcceptedOfferResolver = (
  customerOrgId: string,
  projectId: string,
) => Promise<AcceptedQuoteView | null>;

/** The common offer fields both quote kinds expose — mapped to the shared view. */
const toView = (offer: {
  id: string;
  quotedByOrgId: string;
  currency: string;
  subtotalAmount: string;
  totalAmount: string;
  costBreakdown: unknown;
}): AcceptedQuoteView => ({
  offerId: offer.id,
  vendorOrgId: offer.quotedByOrgId,
  currency: offer.currency,
  subtotalAmount: Number(offer.subtotalAmount),
  totalAmount: Number(offer.totalAmount),
  costBreakdown: offer.costBreakdown,
});

const RESOLVER_FACTORIES: {
  [T in ProjectType]: ((db: DbClient) => AcceptedOfferResolver) | null;
} = {
  // No single accepted vendor/offer (per-line offers) — the PO/PI flow doesn't support it.
  component_sourcing: null,
  pcb_assembly: (db) => async (orgId, projectId) => {
    const offer = await createAssemblyQuotesRepository(db).findAcceptedOffer(
      orgId,
      projectId,
    );
    return offer ? toView(offer) : null;
  },
  pcb_fabrication: (db) => async (orgId, projectId) => {
    const offer = await createFabQuoteRepository(db).findAcceptedOffer(orgId, projectId);
    return offer ? toView(offer) : null;
  },
};

/** Instantiate the per-kind accepted-offer resolvers with the request-scoped db. `null` marks a
 *  kind the PO/PI flow doesn't support. */
export const buildAcceptedOfferResolvers = (
  db: DbClient,
): Record<ProjectType, AcceptedOfferResolver | null> => {
  const entries = Object.entries(RESOLVER_FACTORIES) as [
    ProjectType,
    ((db: DbClient) => AcceptedOfferResolver) | null,
  ][];
  return Object.fromEntries(
    entries.map(([type, make]) => [type, make ? make(db) : null]),
  ) as Record<ProjectType, AcceptedOfferResolver | null>;
};
