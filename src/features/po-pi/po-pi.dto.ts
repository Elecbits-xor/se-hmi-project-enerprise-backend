import type { PoPiAgreementWithVendorRow, PoPiListRow } from './po-pi.repository.js';
import type { AcceptedQuoteView, PoPiAgreement, PoPiListItem } from './po-pi.schema.js';

/** An agreement row (+ vendor name) + the live accepted-quote view → the API shape. `quote` is
 *  null when the project has no currently-accepted offer to render. Pure, no I/O. */
export const toPoPiAgreement = (
  row: PoPiAgreementWithVendorRow,
  quote: AcceptedQuoteView | null,
): PoPiAgreement => ({
  id: row.id,
  projectId: row.projectId,
  vendorOrg: { id: row.vendorOrgId, name: row.vendorOrgName },
  status: row.status,
  poRejectionNote: row.poRejectionNote,
  piRejectionNote: row.piRejectionNote,
  poDocumentKey: row.poDocumentKey,
  piDocumentKey: row.piDocumentKey,
  poIssuedAt: row.poIssuedAt?.toISOString() ?? null,
  poRespondedAt: row.poRespondedAt?.toISOString() ?? null,
  piIssuedAt: row.piIssuedAt?.toISOString() ?? null,
  piRespondedAt: row.piRespondedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  quote,
});

/** A list row → the API list item (state + project summary + counterparty org). */
export const toPoPiListItem = (row: PoPiListRow): PoPiListItem => ({
  id: row.id,
  status: row.status,
  project: { id: row.projectId, type: row.projectType, name: row.projectName },
  counterpartyOrg: { id: row.counterpartyOrgId, name: row.counterpartyOrgName },
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
