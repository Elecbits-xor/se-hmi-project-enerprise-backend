import type { SubmissionRow } from '../../db/schema/index.js';
import type { OrgFace, PortalType } from '../../shared/constants/constants.js';
import type { PlatformSubmissionRow } from './submissions.repository.js';
import type { PlatformSubmission, Submission } from './submissions.schema.js';

/** Pure row -> response mapper. The `z.infer<>` return type keeps the response in step with
 *  the schema; `metadata` is stored jsonb (typed `unknown`) and echoed as-is. */
/**
 * The face a row was written from, as the response states it. Only the customer and vendor trees
 * mount the create route, so any other value is a bug — and it fails loudly here rather than
 * reaching a client as a portal it has no label for.
 */
const orgFaceOf = (portalType: PortalType): OrgFace => {
  if (portalType === 'customer' || portalType === 'vendor') return portalType;
  throw new Error(`Feedback recorded from an unexpected portal: ${portalType}`);
};

export const toSubmission = (s: SubmissionRow): Submission => ({
  id: s.id,
  portalType: orgFaceOf(s.portalType),
  message: s.message,
  metadata: s.metadata ?? null,
  status: s.status,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

/** A platform-inbox row (submission + nested org + submitting member). */
export const toPlatformSubmission = (s: PlatformSubmissionRow): PlatformSubmission => ({
  id: s.id,
  org: { id: s.orgId, name: s.orgName },
  portalType: orgFaceOf(s.portalType),
  message: s.message,
  metadata: s.metadata ?? null,
  status: s.status,
  // Non-null created_by_membership_id ⇒ the membership still exists (it's set null on delete),
  // so the joined name is available (may itself be null if the user has no full name).
  createdBy: s.createdByMembershipId
    ? { id: s.createdByMembershipId, name: s.createdByName }
    : null,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});
