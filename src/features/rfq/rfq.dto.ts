import type { RfqInboxRow, RfqRecipientWithOrgRow } from './rfq.repository.js';
import type { RfqInboxItem, RfqRecipient } from './rfq.schema.js';

/** An rfq_recipients row (joined to its vendor org name) -> the API shape. The vendor org is
 *  surfaced as `{ id, name }`; the customer-side columns (org_id, invited_by) aren't exposed. */
export const toRfqRecipient = (row: RfqRecipientWithOrgRow): RfqRecipient => ({
  id: row.id,
  projectId: row.projectId,
  vendorOrg: { id: row.vendorOrgId, name: row.vendorName },
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** An inbox row -> the vendor's inbox item: the project summary nested under `project`, the
 *  sending customer under `customerOrg`, and where the vendor stands (`status`, `sharedAt`). */
export const toRfqInboxItem = (row: RfqInboxRow): RfqInboxItem => ({
  recipientId: row.recipientId,
  status: row.status,
  sharedAt: row.sharedAt.toISOString(),
  project: {
    id: row.projectId,
    type: row.projectType,
    bomType: row.bomType,
    name: row.name,
    description: row.description,
    createdAt: row.projectCreatedAt.toISOString(),
  },
  customerOrg: { id: row.customerOrgId, name: row.customerOrgName },
  copiedProjectId: row.copiedProjectId,
});
