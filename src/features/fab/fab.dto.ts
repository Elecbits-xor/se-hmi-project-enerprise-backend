import type { FabQuoteStatus } from '../../shared/constants/fab.constants.js';
import type { FabQuoteRow, FabVendorQuoteRow } from './fab.quote.repository.js';
import type { FabProjectRow } from './fab.repository.js';
import type { FabProject, FabQuote, FabVendorQuote } from './fab.types.js';
import type { CreateFabProjectInput } from './fab-schemas/index.js';

/**
 * Row -> response DTO mappers for fabrication projects. Pure functions, no I/O.
 *
 * The jsonb columns come back as `unknown` from the driver; they were validated by Zod on
 * write, so they are asserted back to the documented shape. What makes this safe is the
 * switch at the bottom: the assertions happen per material, inside a branch where
 * `baseMaterial` is a literal, so each group is cast to that substrate's shape rather than
 * to a union that would accept anything.
 */

const toFabVendorQuote = (row: FabVendorQuoteRow): FabVendorQuote => ({
  id: row.id,
  // Widened to the source enum on the way out; the column is TEXT so a new provider
  // doesn't need a migration, and the response schema documents the known set.
  source: row.source as FabVendorQuote['source'],
  quotedByOrgId: row.quotedByOrgId,
  // numeric() arrives as a string to preserve precision; the API exposes a number.
  totalPrice: row.totalPrice === null ? null : Number(row.totalPrice),
  currency: row.currency,
  leadTimeDays: row.leadTimeDays,
  reason: row.reason,
  respondedAt: row.respondedAt?.toISOString() ?? null,
  validUntil: row.validUntil?.toISOString() ?? null,
});

/**
 * The run's outcome, computed from its sources rather than stored.
 *
 * Awaiting beats everything: a run with one price in hand and one vendor still to reply is
 * not finished, so it reads `pending` until every source has answered. After that the split
 * is simply how many produced a price. Derived, so a vendor RFQ answered next week moves
 * the run without anything having to remember to update it.
 */
const rollUpStatus = (vendorQuotes: FabVendorQuoteRow[]): FabQuoteStatus => {
  if (vendorQuotes.length === 0) return 'failed';
  if (vendorQuotes.some((v) => v.respondedAt === null)) return 'pending';
  const priced = vendorQuotes.filter((v) => v.reason === null);
  if (priced.length === 0) return 'failed';
  if (priced.length < vendorQuotes.length) return 'partial';
  return 'completed';
};

/** The customer's view of a quote run. The vendors' raw payloads stay server-side. */
export const toFabQuote = (
  quote: FabQuoteRow,
  vendorQuotes: FabVendorQuoteRow[],
): FabQuote => ({
  id: quote.id,
  status: rollUpStatus(vendorQuotes),
  selectedVendorQuoteId: quote.selectedVendorQuoteId,
  vendorQuotes: vendorQuotes.map(toFabVendorQuote),
  createdAt: quote.createdAt.toISOString(),
});

/** The fields every arm shares, assembled once. */
const baseFields = (
  row: FabProjectRow,
  gerberFileIds: string[],
  quote: FabQuote | null,
) => ({
  id: row.id,
  orgId: row.orgId,
  createdByMembershipId: row.createdByMembershipId,
  name: row.name,
  description: row.description,
  buildType: (row.buildType ?? undefined) as CreateFabProjectInput['buildType'],
  pcbQuantity: row.pcbQuantity,
  gerberFileIds,
  quote,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * A fab_projects row -> the API shape.
 *
 * The switch is total over the six substrates: a seventh fails to compile here until it
 * is handled, so a new material can never be returned as a half-mapped object. A single
 * cast couldn't do this — the response type is a union, and only the branch tells the
 * compiler which member is being built.
 */
export const toFabProject = (
  row: FabProjectRow,
  gerberFileIds: string[],
  quote: FabQuote | null,
): FabProject => {
  const base = baseFields(row, gerberFileIds, quote);
  const groups = {
    pcbSpecification: row.pcbSpecification,
    packagingAndHandling: row.packagingAndHandling,
    testingQualityAndIdentification: row.testingQualityAndIdentification,
    electricalAndSurface: row.electricalAndSurface,
    edgeAndMechanical: row.edgeAndMechanical,
    viasAndDrill: row.viasAndDrill,
    orderPreferences: row.orderPreferences,
  };

  switch (row.baseMaterial as FabProject['baseMaterial']) {
    case 'fr4':
      return { ...base, baseMaterial: 'fr4', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'fr4' }
      >;
    case 'aluminum':
      return { ...base, baseMaterial: 'aluminum', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'aluminum' }
      >;
    case 'copper':
      return { ...base, baseMaterial: 'copper', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'copper' }
      >;
    case 'flex':
      return { ...base, baseMaterial: 'flex', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'flex' }
      >;
    case 'rogers':
      return { ...base, baseMaterial: 'rogers', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'rogers' }
      >;
    case 'ptfe_teflon':
      return { ...base, baseMaterial: 'ptfe_teflon', ...groups } as Extract<
        FabProject,
        { baseMaterial: 'ptfe_teflon' }
      >;
  }
};
