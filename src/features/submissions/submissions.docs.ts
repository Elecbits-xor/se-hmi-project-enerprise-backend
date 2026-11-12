import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { ORG_FACES } from '../../shared/constants/constants.js';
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
  // One router on both trees; the face it is sent through is the face the row records.
  for (const face of ORG_FACES) {
    registry.registerPath({
      method: 'post',
      path: `/${face}/orgs/{orgId}/submissions`,
      tags: ['Submissions'],
      summary: `Send feedback to the Elecbits team (${face} portal)`,
      description:
        'Any member of the org may send it; there is no permission gate. The row records the ' +
        `face it came through (\`${face}\`), read from the caller's membership rather than the ` +
        'body. The admin console sends through the customer tree.',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid() }),
        body: jsonBody(createSubmissionSchema),
      },
      responses: {
        201: jsonResponse('Created', submissionSchema),
        400: errorResponse('Invalid organization id or request body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org on this portal'),
        default: errorResponse('Unexpected error'),
      },
    });
  }

  registry.registerPath({
    method: 'get',
    path: '/platform/submissions',
    tags: ['Submissions'],
    summary: 'List feedback across all orgs (filter by portal/status, paged) — god-mode',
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
