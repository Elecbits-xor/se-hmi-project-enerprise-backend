import type { DbClient } from '../../db/client.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import { createAssemblyQuotesRepository } from '../assembly/assembly.quotes.repository.js';
import { createBoxBuildQuotesRepository } from '../boxbuild/boxbuild.quotes.repository.js';
import { createQuoteRepository as createCsQuoteRepository } from '../component-sourcing/component-sourcing.quote.repository.js';
import { createFabQuoteRepository } from '../fab/fab.quote.repository.js';
import type { AcceptedQuoteView } from './po-pi.schema.js';

/**
 * Resolving a project's ACCEPTED offer is the one kind-specific thing the PO/PI flow needs, so it
 * lives behind a registry — the same seam as `buildProjectSources` / `buildProjectDetailFetchers`
 * — instead of an `if (kind === …)` in the service.
 *
 * `RESOLVER_FACTORIES` is a TOTAL mapped type over `ProjectType`: adding a project kind fails to
 * compile until it is listed here. A kind maps to `null` when the PO/PI flow cannot serve it, so
 * **membership with a non-null resolver IS the set of kinds the flow supports** — the service reads
 * that, never a hardcoded kind check. Every kind resolves today; the `null` case remains for the
 * next kind added, which compiles only once it has been considered.
 */

/**
 * How a project kind answers the two questions the PO/PI flow asks about acceptance.
 *
 * It used to be one function returning "the" accepted quote, which callers then filtered by
 * vendor. That only holds while a project has a single acceptance. Component sourcing accepts per
 * BOM line, so a project can have several accepted vendors at once and "the" accepted quote does
 * not exist — the vendor has to be an INPUT, not something discovered from the answer
 * (docs/23 §14).
 */
export interface AcceptedQuoteResolver {
  /** This vendor's accepted quote on the project, or null if it holds none.
   *
   *  One method, because the caller always names the vendor — so "does this vendor hold an
   *  accepted quote" and "what is it" are the same question and the same query. */
  forVendor: (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ) => Promise<AcceptedQuoteView | null>;
}

/** The common offer fields quote kinds expose — mapped to the shared view. */
const toView = (offer: {
  id: string;
  quotedByOrgId: string;
  currency: string;
  subtotalAmount: string;
  totalAmount: string;
  costBreakdown?: unknown;
}): AcceptedQuoteView => ({
  offerId: offer.id,
  vendorOrgId: offer.quotedByOrgId,
  currency: offer.currency,
  subtotalAmount: Number(offer.subtotalAmount),
  totalAmount: Number(offer.totalAmount),
  costBreakdown: offer.costBreakdown ?? null,
});

/** Both single-acceptance kinds answer identically off their one accepted offer: it counts only
 *  for the vendor that authored it. */
const singleAcceptance = (
  findAcceptedOffer: (
    orgId: string,
    projectId: string,
  ) => Promise<Parameters<typeof toView>[0] | undefined>,
): AcceptedQuoteResolver => ({
  forVendor: async (orgId, projectId, vendorOrgId) => {
    const offer = await findAcceptedOffer(orgId, projectId);
    // Only if it is still THIS vendor's. A terminal agreement can outlive its acceptance (the
    // customer moved to another vendor), so returning "whatever is accepted now" would render
    // vendor A's rejected agreement with vendor B's price.
    return offer && offer.quotedByOrgId === vendorOrgId ? toView(offer) : null;
  },
});

const RESOLVER_FACTORIES: {
  [T in ProjectType]: ((db: DbClient) => AcceptedQuoteResolver) | null;
} = {
  component_sourcing: (db) => {
    const repo = createCsQuoteRepository(db);
    return {
      forVendor: async (orgId, projectId, vendorOrgId) => {
        const rows = await repo.findAcceptedTotalForVendor(orgId, projectId, vendorOrgId);

        // Empty = nothing accepted. More than one row = a mixed-currency acceptance, refused
        // rather than converted: a PO is a signed commitment, so an absent total the customer
        // must resolve beats a confident one computed on the hardcoded FX rate (docs/23 §15).
        //
        // The mixed case should be unreachable — a vendor's offers on a project are held to one
        // currency (docs/23 §16) — but enrichment writes offers WITHOUT passing that guard, so this stays
        // as a backstop rather than an assertion.
        if (rows.length !== 1) return null;
        const [{ currency, total }] = rows;

        return {
          // No single offer: this vendor's quote is `lineCount` accepted lines summed.
          offerId: null,
          vendorOrgId,
          currency,
          // Identical by design — component sourcing has no tax pass yet (checkout snapshots
          // taxRateBps 0), so reporting a distinct subtotal would be inventing one.
          subtotalAmount: Number(total),
          totalAmount: Number(total),
          // Fabrication's fixed cost parameters (pcbCost / freight / margin) have no meaning
          // for a per-line basket.
          costBreakdown: null,
        };
      },
    };
  },
  pcb_assembly: (db) =>
    singleAcceptance((orgId, projectId) =>
      createAssemblyQuotesRepository(db).findAcceptedOffer(orgId, projectId),
    ),
  pcb_fabrication: (db) =>
    singleAcceptance((orgId, projectId) =>
      createFabQuoteRepository(db).findAcceptedOffer(orgId, projectId),
    ),
  boxbuild: (db) => {
    const repo = createBoxBuildQuotesRepository(db);
    return {
      forVendor: async (orgId, projectId, vendorOrgId) => {
        const offer = await repo.findAcceptedOffer(orgId, projectId);
        if (!offer || offer.quotedByOrgId !== vendorOrgId) return null;
        const lines = await repo.listLinesByOfferIds([offer.id]);
        const costBreakdown = lines.map((l) => ({
          unitType: l.lineKind,
          label: l.lineKind
            .split('_')
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' '),
          quantity: 1,
          unitCost: Number(l.totalAmount),
          amortization: false,
        }));
        return {
          offerId: offer.id,
          vendorOrgId: offer.quotedByOrgId,
          currency: offer.currency,
          subtotalAmount: Number(offer.subtotalAmount),
          totalAmount: Number(offer.totalAmount),
          costBreakdown,
        };
      },
    };
  },
};

/** Instantiate the per-kind accepted-offer resolvers with the request-scoped db. `null` marks a
 *  kind the PO/PI flow doesn't support. */
export const buildAcceptedQuoteResolvers = (
  db: DbClient,
): Record<ProjectType, AcceptedQuoteResolver | null> => {
  const entries = Object.entries(RESOLVER_FACTORIES) as [
    ProjectType,
    ((db: DbClient) => AcceptedQuoteResolver) | null,
  ][];
  return Object.fromEntries(
    entries.map(([type, make]) => [type, make ? make(db) : null]),
  ) as Record<ProjectType, AcceptedQuoteResolver | null>;
};
