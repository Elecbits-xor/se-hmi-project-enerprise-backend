import createError from 'http-errors';
import type { OrgFace, SubmissionStatus } from '../../shared/constants/constants.js';
import { toPlatformSubmission, toSubmission } from './submissions.dto.js';
import type { SubmissionsRepository } from './submissions.repository.js';
import type {
  CreateSubmissionInput,
  ListSubmissionsQuery,
  Submission,
  SubmissionList,
} from './submissions.schema.js';

/**
 * Submissions business logic: a member's feedback, and the platform's triage of it. The body comes
 * pre-validated; here the row is shaped — the rating goes into `metadata`, and the face is the one
 * the caller's membership was resolved on.
 */
export const createSubmissionsService = (deps: { repo: SubmissionsRepository }) => {
  const { repo } = deps;

  const create = async (
    ctx: { orgId: string; membershipId: string; portalType: OrgFace },
    input: CreateSubmissionInput,
  ): Promise<Submission> => {
    // The rating is optional and rides in `metadata`; a message alone stores none.
    const metadata = input.rating !== undefined ? { rating: input.rating } : null;

    const row = await repo.insert({
      orgId: ctx.orgId,
      createdByMembershipId: ctx.membershipId,
      // The face the membership was resolved on — the tree the request came through.
      portalType: ctx.portalType,
      message: input.message,
      metadata,
    });
    return toSubmission(row);
  };

  /** Platform inbox: a page of submissions across all orgs, filtered by portal and status. */
  const listForPlatform = async (
    query: ListSubmissionsQuery,
  ): Promise<SubmissionList> => {
    const { portalType, status, limit, offset } = query;
    const { rows, total } = await repo.list({ portalType, status, limit, offset });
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
