import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createSubmissionSchema,
  listSubmissionsQuerySchema,
  submissionListSchema,
  submissionSchema,
  updateSubmissionStatusSchema,
} from './submissions.schema.js';

/** OpenAPI registration for the submissions routes. */
export const registerSubmissionsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/submissions',
    tags: ['Submissions'],
    summary: 'Submit a consult query or feedback (same endpoint, different kind)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createSubmissionSchema),
    },
    responses: {
      201: jsonResponse('Created', submissionSchema),
      400: errorResponse('Invalid organization id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): the staff inbox across all orgs.
  registry.registerPath({
    method: 'get',
    path: '/platform/submissions',
    tags: ['Submissions'],
    summary: 'List submissions across all orgs (filter by kind/status, paged) — god-mode',
    security: [{ bearerAuth: [] }],
    request: {
      query: listSubmissionsQuerySchema,
    },
    responses: {
      200: jsonResponse('A page of submissions', submissionListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/submissions/{id}',
    tags: ['Submissions'],
    summary: "Update a submission's status (triage) — god-mode",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ id: z.string().uuid() }),
      body: jsonBody(updateSubmissionStatusSchema),
    },
    responses: {
      200: jsonResponse('The updated submission', submissionSchema),
      400: errorResponse('Invalid submission id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Submission not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
