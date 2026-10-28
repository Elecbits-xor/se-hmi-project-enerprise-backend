import type { SubmissionRow } from '../../db/schema/index.js';
import type { PlatformSubmissionRow } from './submissions.repository.js';
import type { PlatformSubmission, Submission } from './submissions.schema.js';

/** Pure row -> response mapper. The `z.infer<>` return type keeps the response in step with
 *  the schema; `metadata` is stored jsonb (typed `unknown`) and echoed as-is. */
export const toSubmission = (s: SubmissionRow): Submission => ({
  id: s.id,
  portalType: s.portalType as Submission['portalType'],
  message: s.message,
  metadata: s.metadata ?? null,
  status: s.status,
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
});

/** A platform-inbox row (submission + nested customer org + submitting member). */
export const toPlatformSubmission = (s: PlatformSubmissionRow): PlatformSubmission => ({
  id: s.id,
  org: { id: s.orgId, name: s.orgName },
  portalType: s.portalType as Submission['portalType'],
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
