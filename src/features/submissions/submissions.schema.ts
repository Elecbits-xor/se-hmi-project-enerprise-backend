import { ORG_FACES, SUBMISSION_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Submissions request/response schemas — feedback a member sends the Elecbits team, and the
 * platform's view of it.
 */

/**
 * Feedback: a message and an optional 1–5 rating (stored in `metadata`).
 *
 * No `kind` and no `category`: submissions are feedback only. No portal either — the face it
 * came from is the membership's, read server-side.
 */
export const createSubmissionSchema = z
  .object({
    message: z.string().trim().min(1).max(5000),
    rating: z.number().int().min(1).max(5).optional(),
  })
  .strict()
  .openapi('CreateSubmission');

export type CreateSubmissionInput = z.infer<typeof createSubmissionSchema>;

/** A submission as returned after create. */
export const submissionSchema = z
  .object({
    id: z.string().uuid(),
    // The face it was sent from: `customer` (the admin console writes as customer) or `vendor`.
    portalType: z.enum(ORG_FACES),
    message: z.string(),
    metadata: z.unknown().nullable(),
    status: z.enum(SUBMISSION_STATUSES),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Submission');

export type Submission = z.infer<typeof submissionSchema>;

/**
 * Platform (god-mode) list: submissions across ALL orgs, for the staff inbox. Filter by kind
 * and status; paged newest-first. Each row carries the customer org (id + name) since the
 * inbox spans tenants.
 */
export const listSubmissionsQuerySchema = z.object({
  // Narrow to one face's feedback.
  portalType: z.enum(ORG_FACES).optional(),
  status: z.enum(SUBMISSION_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListSubmissionsQuery = z.infer<typeof listSubmissionsQuerySchema>;

/** A submission in the platform inbox — the base fields plus the customer org it came from and
 *  the member who submitted it, each as a nested { id, name }. `createdBy` is null once the
 *  submitting membership has been removed. */
export const platformSubmissionSchema = z
  .object({
    id: z.string().uuid(),
    org: z.object({ id: z.string().uuid(), name: z.string() }),
    // The face it was sent from: `customer` (the admin console writes as customer) or `vendor`.
    portalType: z.enum(ORG_FACES),
    message: z.string(),
    metadata: z.unknown().nullable(),
    status: z.enum(SUBMISSION_STATUSES),
    createdBy: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('PlatformSubmission');

export type PlatformSubmission = z.infer<typeof platformSubmissionSchema>;

export const submissionListSchema = z
  .object({
    submissions: z.array(platformSubmissionSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('SubmissionList');

export type SubmissionList = z.infer<typeof submissionListSchema>;

/** Platform status update (triage): open / closed. */
export const updateSubmissionStatusSchema = z
  .object({
    status: z.enum(SUBMISSION_STATUSES),
  })
  .strict()
  .openapi('UpdateSubmissionStatus');

export type UpdateSubmissionStatusInput = z.infer<typeof updateSubmissionStatusSchema>;
