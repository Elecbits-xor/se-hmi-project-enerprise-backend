import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { createFabProjectSchema, fabProjectSchema } from './fab.schema.js';

/**
 * OpenAPI registration for the fabrication routes.
 *
 * Both schemas are discriminated unions, so Swagger renders `oneOf` over the six
 * substrates with `baseMaterial` as the discriminator — each material's real fields,
 * rather than one union-of-everything object with everything optional.
 */
export const registerFabDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/fab/projects',
    tags: ['PCB Fabrication'],
    summary: 'Create a PCB-fabrication project and quote it',
    description:
      'Creates the project from an already-uploaded Gerber archive, then prices it ' +
      'against JLCPCB. A vendor failure does not fail the request: the project is ' +
      'returned with a quote whose status is `failed` and whose vendor row carries the ' +
      'reason.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createFabProjectSchema),
    },
    responses: {
      201: jsonResponse('Fabrication project created', fabProjectSchema),
      400: errorResponse(
        'Validation error — an unknown field, or an option this material does not offer',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      409: errorResponse('A Gerber file is missing or already linked to a project'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/fab/projects/{id}',
    tags: ['PCB Fabrication'],
    summary: 'Get a fabrication project with its linked files and current quote',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Fabrication project', fabProjectSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Fabrication project not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
