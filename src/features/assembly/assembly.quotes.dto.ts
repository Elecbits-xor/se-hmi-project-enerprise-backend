import type {
  AssemblyQuoteOfferRow,
  AssemblyQuoteOrgSelectionRow,
} from '../../db/schema/index.js';
import type {
  AssemblyQuoteOffer,
  AssemblyQuoteOrgSelection,
} from './assembly.quotes.schema.js';

/**
 * Pure row -> response mapper for assembly-quote offers. The return type is the `z.infer<>`
 * DTO, so a schema change fails to compile here until the mapper is updated. `costBreakdown`
 * is stored jsonb (typed `unknown`); it's echoed as the schema's line array.
 */
export const toAssemblyQuoteOffer = (o: AssemblyQuoteOfferRow): AssemblyQuoteOffer => ({
  id: o.id,
  assemblyQuoteId: o.assemblyQuoteId,
  projectId: o.projectId,
  quotedByOrgId: o.quotedByOrgId,
  quotedByMembershipId: o.quotedByMembershipId,
  currency: o.currency,
  boardsCount: o.boardsCount,
  costBreakdown: o.costBreakdown as AssemblyQuoteOffer['costBreakdown'],
  // numeric columns come back as strings — return rupees as numbers for the client.
  subtotalAmount: Number(o.subtotalAmount),
  totalAmount: Number(o.totalAmount),
  note: o.note,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

/** A quoting org's forwarded pick (tier 2). */
export const toAssemblyQuoteOrgSelection = (
  s: AssemblyQuoteOrgSelectionRow,
): AssemblyQuoteOrgSelection => ({
  id: s.id,
  assemblyQuoteId: s.assemblyQuoteId,
  projectId: s.projectId,
  quotedByOrgId: s.quotedByOrgId,
  selectedOfferId: s.selectedOfferId,
  selectedByMembershipId: s.selectedByMembershipId,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});
