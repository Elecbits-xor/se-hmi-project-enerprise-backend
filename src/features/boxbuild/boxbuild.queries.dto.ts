import type { FileRef } from './boxbuild-sections/index.js';
import type { BoxBuildRequirementQueryView } from './boxbuild.queries.repository.js';
import type { RequirementQuery } from './boxbuild.queries.schema.js';

/**
 * Row -> response mapper for requirement queries. Pure, no I/O. The text and jsonb columns come
 * back loosely typed from the driver; they were validated by Zod on the way in, so they are
 * asserted back to the documented shape here, as boxbuild.dto.ts does for sections.
 */
export const toRequirementQuery = (
  row: BoxBuildRequirementQueryView,
): RequirementQuery => ({
  id: row.id,
  projectId: row.projectId,
  kind: row.kind as RequirementQuery['kind'],
  title: row.title,
  detail: row.detail,
  category: row.category,
  section: row.section as RequirementQuery['section'],
  boardIndex: row.boardIndex,
  slotKey: row.slotKey,
  targetPath: row.targetPath,
  responseKind: row.responseKind as RequirementQuery['responseKind'],
  isBlocking: row.isBlocking,
  sortOrder: row.sortOrder,
  attachments: row.attachments as FileRef[],
  status: row.status as RequirementQuery['status'],
  answerText: row.answerText,
  answerFiles: row.answerFiles as FileRef[],
  answeredAt: row.answeredAt?.toISOString() ?? null,
  answeredBy: row.answeredByName ? { name: row.answeredByName } : null,
  reviewNote: row.reviewNote,
  resolvedAt: row.resolvedAt?.toISOString() ?? null,
  // A slot note is the customer's own words, not something anyone raised for it to answer.
  raisedBy:
    row.kind === 'question' && row.raisedByOrgName
      ? { orgName: row.raisedByOrgName, name: row.raisedByName }
      : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
