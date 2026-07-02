import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { z } from '../../shared/zod.js';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { createProjectSchema, projectSchema } from './component-sourcing.schema.js';

/** OpenAPI registration for the component-sourcing routes. */
export const registerComponentSourcingDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/orgs/{orgId}/component-sourcing/projects',
    tags: ['Component Sourcing'],
    summary: 'Create a project (owner only)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createProjectSchema),
    },
    responses: {
      201: jsonResponse('Created', projectSchema),
      400: errorResponse('Invalid organization id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org, or not an owner'),
      default: errorResponse('Unexpected error'),
    },
  });
};
