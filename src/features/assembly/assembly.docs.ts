import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { assemblyProjectSchema, createAssemblyProjectSchema } from './assembly.schema.js';

/** OpenAPI registration for the assembly project routes. */
export const registerAssemblyDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/assembly/projects',
    tags: ['PCB Assembly'],
    summary: 'Create a PCB-assembly project from already-uploaded files',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createAssemblyProjectSchema),
    },
    responses: {
      201: jsonResponse('Assembly project created', assemblyProjectSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      409: errorResponse(
        'A BOM, Gerber, or Pick & Place file is missing or already linked',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): an admin creates an assembly project FOR the customer org in the path.
  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/assembly/projects',
    tags: ['PCB Assembly'],
    summary: 'Create a PCB-assembly project for a customer org — god-mode',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createAssemblyProjectSchema),
    },
    responses: {
      201: jsonResponse('Assembly project created', assemblyProjectSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization not found'),
      409: errorResponse(
        'A BOM, Gerber, or Pick & Place file is missing or already linked',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/assembly/projects/{id}',
    tags: ['PCB Assembly'],
    summary: 'Get an assembly project with its linked files and stage timeline',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Assembly project', assemblyProjectSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Assembly project not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
