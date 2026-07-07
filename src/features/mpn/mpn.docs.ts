import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { mpnLookupResponseSchema, mpnLookupSchema } from './mpn.schema.js';

/** OpenAPI registration for the MPN lookup route. */
export const registerMpnDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/mpn/lookup',
    tags: ['MPN'],
    summary: 'Batch lookup MPNs in the components catalog',
    security: [{ bearerAuth: [] }],
    request: {
      body: jsonBody(mpnLookupSchema),
    },
    responses: {
      200: jsonResponse(
        'Per-MPN match results, keyed by uppercased MPN',
        mpnLookupResponseSchema,
      ),
      400: errorResponse('Invalid request body (empty or over 500 MPNs)'),
      401: errorResponse('Missing, invalid, or expired token'),
      503: errorResponse('Component lookup is not configured'),
      default: errorResponse('Unexpected error'),
    },
  });
};
