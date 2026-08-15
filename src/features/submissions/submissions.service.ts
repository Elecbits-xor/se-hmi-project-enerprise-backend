import createError from 'http-errors';
import type { SubmissionStatus } from '../../shared/constants/constants.js';
import { toPlatformSubmission, toSubmission } from './submissions.dto.js';
import type { SubmissionsRepository } from './submissions.repository.js';
import type {
  CreateSubmissionInput,
  ListSubmissionsQuery,
  Submission,
  SubmissionList,
} from './submissions.schema.js';

/**
 * Submissions business logic. A customer submits a consult query (feedback later). The kind's
 * own fields come pre-validated by the discriminated-union schema; here we shape the row —
 * category only applies to kinds that categorize (consult), and any kind-specific extras go
 * into `metadata`.
 */
export const createSubmissionsService = (deps: { repo: SubmissionsRepository }) => {
  const { repo } = deps;

  const create = async (
    ctx: { orgId: string; membershipId: string },
    input: CreateSubmissionInput,
  ): Promise<Submission> => {
    // Only consult categorizes; feedback's kind-specific `rating` rides in `metadata`.
    const category = input.kind === 'consult' ? input.category : null;
    const metadata =
      input.kind === 'feedback' && input.rating !== undefined
        ? { rating: input.rating }
        : null;

    const row = await repo.insert({
      orgId: ctx.orgId,
      createdByMembershipId: ctx.membershipId,
      kind: input.kind,
      category,
      message: input.message,
      metadata,
    });
    return toSubmission(row);
  };

  /** Platform inbox: a page of submissions across all orgs, filtered by kind/status. */
  const listForPlatform = async (
    query: ListSubmissionsQuery,
  ): Promise<SubmissionList> => {
    const { kind, status, limit, offset } = query;
    const { rows, total } = await repo.list({ kind, status, limit, offset });
    return {
      submissions: rows.map(toPlatformSubmission),
      pagination: { total, limit, offset },
    };
  };

  /** Platform triage: set a submission's status. 404 if it doesn't exist. */
  const updateStatus = async (
    id: string,
    status: SubmissionStatus,
  ): Promise<Submission> => {
    const row = await repo.updateStatus(id, status);
    if (!row) throw createError(404, 'Submission not found');
    return toSubmission(row);
  };

  return { create, listForPlatform, updateStatus };
};

export type SubmissionsService = ReturnType<typeof createSubmissionsService>;
