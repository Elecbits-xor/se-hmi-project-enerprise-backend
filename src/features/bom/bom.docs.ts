import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  actForCustomerQuery,
  errorResponse,
  jsonBody,
  jsonResponse,
} from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { bomFileSchema, updateBomSchema } from './bom.schema.js';

/** OpenAPI registration for the BOM file routes. */
export const registerBomDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/bom-files/{id}',
    tags: ['BOM'],
    summary: 'Get a BOM file and its parsed JSON',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      query: actForCustomerQuery,
    },
    responses: {
      200: jsonResponse('BOM file', bomFileSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('BOM file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/bom-files/{id}',
    tags: ['BOM'],
    summary: 'Save the client-edited BOM (updated_bom)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      query: actForCustomerQuery,
      body: jsonBody(updateBomSchema),
    },
    responses: {
      200: jsonResponse('BOM file', bomFileSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('BOM file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): view/edit any customer org's BOM file (org from the path).
  registry.registerPath({
    method: 'get',
    path: '/platform/organizations/{orgId}/bom-files/{id}',
    tags: ['BOM'],
    summary: "Get any org's BOM file and its parsed JSON — god-mode",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('BOM file', bomFileSchema),
      400: errorResponse('Invalid organization or BOM file id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or BOM file not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/platform/organizations/{orgId}/bom-files/{id}',
    tags: ['BOM'],
    summary: 'Save the edited BOM for any org (updated_bom) — god-mode',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), id: z.string().uuid() }),
      body: jsonBody(updateBomSchema),
    },
    responses: {
      200: jsonResponse('BOM file', bomFileSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or BOM file not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
