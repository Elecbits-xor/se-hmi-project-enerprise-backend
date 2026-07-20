import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createProjectSchema,
  projectSchema,
  quotationsResponseSchema,
} from './component-sourcing.schema.js';

/** OpenAPI registration for the component-sourcing routes. */
export const registerComponentSourcingDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/orgs/{orgId}/component-sourcing/projects',
    tags: ['Component Sourcing'],
    summary: 'Create a project from an uploaded BOM',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createProjectSchema),
    },
    responses: {
      201: jsonResponse('Created', projectSchema),
      400: errorResponse('Invalid organization id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      409: errorResponse('One or more BOM files not found or already linked'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/orgs/{orgId}/component-sourcing/projects/{id}',
    tags: ['Component Sourcing'],
    summary: 'Get a project',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Project', projectSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/orgs/{orgId}/component-sourcing/bom-files/{bomFileId}/quotations',
    tags: ['Component Sourcing'],
    summary: "Poll a BOM file's quotations (progress + per-provider offers per line)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), bomFileId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Quotations progress and lines', quotationsResponseSchema),
      400: errorResponse('Invalid organization or BOM file id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      default: errorResponse('Unexpected error'),
    },
  });
};
