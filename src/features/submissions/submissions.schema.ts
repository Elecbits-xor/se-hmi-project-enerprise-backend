import {
  CONSULT_CATEGORIES,
  SUBMISSION_KINDS,
  SUBMISSION_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Submissions request/response schemas. Create is a DISCRIMINATED UNION on `kind`, so each
 * kind carries exactly its own fields and a new kind slots in as another member — no change to
 * the ones before it.
 */

/** The "consult" section: pick a category, type a query. */
const consultSubmissionSchema = z.object({
  kind: z.literal('consult'),
  category: z.enum(CONSULT_CATEGORIES),
  message: z.string().trim().min(1).max(5000),
});

/** Feedback: a message and an optional 1–5 rating (stored in `metadata`). */
const feedbackSubmissionSchema = z.object({
  kind: z.literal('feedback'),
  message: z.string().trim().min(1).max(5000),
  rating: z.number().int().min(1).max(5).optional(),
});

export const createSubmissionSchema = z
  .discriminatedUnion('kind', [consultSubmissionSchema, feedbackSubmissionSchema])
  .openapi('CreateSubmission');

export type CreateSubmissionInput = z.infer<typeof createSubmissionSchema>;

/** A submission as returned after create. */
export const submissionSchema = z
  .object({
    id: z.string().uuid(),
    kind: z.enum(SUBMISSION_KINDS),
    category: z.string().nullable(),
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
  kind: z.enum(SUBMISSION_KINDS).optional(),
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
    kind: z.enum(SUBMISSION_KINDS),
    category: z.string().nullable(),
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
