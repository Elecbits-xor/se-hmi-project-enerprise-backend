import type { RfqInboxRow, RfqRecipientWithOrgRow } from './rfq.repository.js';
import type { ProjectDetail } from '../projects/projects.types.js';
import {
  DEFAULT_RFQ_RECIPIENT_SLUGS,
  type RfqRecipientStatus,
} from '../../shared/constants/constants.js';
import type { RfqInboxItem, RfqRecipient, SharedProjectDetail } from './rfq.schema.js';

/** An rfq_recipients row (joined to its vendor org name) -> the API shape. The vendor org is
 *  surfaced as `{ id, name }`; the customer-side columns (org_id, invited_by) aren't exposed. */
export const toRfqRecipient = (row: RfqRecipientWithOrgRow): RfqRecipient => ({
  id: row.id,
  projectId: row.projectId,
  vendorOrg: { id: row.vendorOrgId, name: row.vendorName },
  status: row.status,
  isDefaultRecipient: DEFAULT_RFQ_RECIPIENT_SLUGS.includes(row.vendorSlug),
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
  createdBy: row.createdByMembershipId
    ? { id: row.createdByMembershipId, name: row.createdByName }
    : null,
  copiedProjectId: row.copiedProjectId,
});

/** The vendor's read of a shared project: the kind-tagged detail folded so `type` sits on the
 *  project, this vendor's RFQ standing beside it, and whether the caller has copied it. */
export const toSharedProjectDetail = (
  detail: ProjectDetail,
  rfq: { status: RfqRecipientStatus; sharedAt: Date },
  copiedProjectId: string | null,
): SharedProjectDetail => ({
  // The union is preserved kind by kind; spreading a union loses that pairing, hence the cast.
  project: { ...detail.project, type: detail.type } as SharedProjectDetail['project'],
  rfq: { status: rfq.status, sharedAt: rfq.sharedAt.toISOString() },
  copiedProjectId,
});
