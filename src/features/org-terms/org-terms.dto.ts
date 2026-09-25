import type { OrgTermsRow } from '../../db/schema/index.js';
import type { OrgTerms } from './org-terms.types.js';

/**
 * Row -> response mapper. Pure, so the service stays rules + orchestration.
 *
 * `content` goes out exactly as stored, which is safe precisely because it was sanitised on the
 * way in (`org-terms.sanitize.ts`) — there is no second cleaning step here, and there should not
 * be one.
 */
export const toOrgTerms = (row: OrgTermsRow): OrgTerms => ({
  id: row.id,
  kind: row.kind,
  title: row.title,
  effectiveDate: row.effectiveDate,
  content: row.content,
  isDefault: row.isDefault,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
