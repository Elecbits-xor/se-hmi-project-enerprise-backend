import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { mpnLookupResponseSchema, mpnLookupSchema } from './mpn.schema.js';

/** OpenAPI registration for the MPN lookup route. */
export const registerMpnDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/mpn/lookup',
    tags: ['MPN'],
    summary: 'Batch lookup MPNs (components catalog, with web-search fallback)',
    description:
      'Two-tier existence check. Tier 1 is the components catalog (authoritative; ' +
      'returns make + description). For catalog misses, Tier 2 confirms existence via ' +
      'a web search of trusted distributor/manufacturer/Octopart domains — those hits ' +
      'have source "web" and no make/description. Every requested MPN is present in the ' +
      'response, keyed by its uppercased form.',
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
      503: errorResponse('MPN lookup is not configured (no catalog and no web fallback)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
