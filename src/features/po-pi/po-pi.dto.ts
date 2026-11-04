import type { PoPiAgreementDetailRow, PoPiListRow } from './po-pi.repository.js';
import type { AcceptedQuoteView, PoPiAgreement, PoPiListItem } from './po-pi.schema.js';

/** A member reference `{ id, name }`, or null when that transition hasn't happened (no membership
 *  id). `name` is null when the member is gone / unnamed. */
const memberRef = (id: string | null, name: string | null) => (id ? { id, name } : null);

/** An agreement detail row (+ both org names + actor names) + the live accepted-quote view → the
 *  API shape. `quote` is null when the project has no currently-accepted offer to render. Pure. */
export const toPoPiAgreement = (
  row: PoPiAgreementDetailRow,
  quote: AcceptedQuoteView | null,
): PoPiAgreement => ({
  id: row.id,
  projectId: row.projectId,
  customerOrg: { id: row.customerOrgId, name: row.customerOrgName },
  vendorOrg: { id: row.vendorOrgId, name: row.vendorOrgName },
  poNumber: row.poNumber,
  piNumber: row.piNumber,
  status: row.status,
  poRejectionNote: row.poRejectionNote,
  piRejectionNote: row.piRejectionNote,
  poDocumentKey: row.poDocumentKey,
  piDocumentKey: row.piDocumentKey,
  requiredDeliveryDate: row.requiredDeliveryDate ?? null,
  committedDeliveryDate: row.committedDeliveryDate ?? null,
  billingSnapshot: row.billingSnapshot ?? null,
  shippingSnapshot: row.shippingSnapshot ?? null,
  sellerBillingSnapshot: row.sellerBillingSnapshot ?? null,
  sellerShipFromSnapshot: row.sellerShipFromSnapshot ?? null,
  buyerTermsSnapshot: row.buyerTermsSnapshot ?? null,
  sellerTermsSnapshot: row.sellerTermsSnapshot ?? null,
  issuedByMembership: memberRef(row.issuedByMembershipId, row.issuedByName),
  poRespondedByMembership: memberRef(
    row.poRespondedByMembershipId,
    row.poRespondedByName,
  ),
  piIssuedByMembership: memberRef(row.piIssuedByMembershipId, row.piIssuedByName),
  piRespondedByMembership: memberRef(
    row.piRespondedByMembershipId,
    row.piRespondedByName,
  ),
  poIssuedAt: row.poIssuedAt?.toISOString() ?? null,
  poRespondedAt: row.poRespondedAt?.toISOString() ?? null,
  piIssuedAt: row.piIssuedAt?.toISOString() ?? null,
  piRespondedAt: row.piRespondedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  quote,
});

/** A list row → the API list item (state + project summary + both orgs). */
export const toPoPiListItem = (row: PoPiListRow): PoPiListItem => ({
  id: row.id,
  poNumber: row.poNumber,
  piNumber: row.piNumber,
  status: row.status,
  project: {
    id: row.projectId,
    type: row.projectType,
    // Only where it means something: a sourcing project. Left out, not null, on the rest.
    ...(row.bomType ? { bomType: row.bomType } : {}),
    name: row.projectName,
  },
  customerOrg: { id: row.customerOrgId, name: row.customerOrgName },
  vendorOrg: { id: row.vendorOrgId, name: row.vendorOrgName },
  side: row.side,
  poIssuedAt: row.poIssuedAt?.toISOString() ?? null,
  poRespondedAt: row.poRespondedAt?.toISOString() ?? null,
  piIssuedAt: row.piIssuedAt?.toISOString() ?? null,
  piRespondedAt: row.piRespondedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
