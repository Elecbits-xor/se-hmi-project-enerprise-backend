import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { mpnLookupResponseSchema, mpnLookupSchema } from './mpn.schema.js';

/** OpenAPI registration for the MPN lookup route. */
export const registerMpnDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/mpn/lookup',
    tags: ['MPN'],
    summary: 'Batch lookup MPNs, or discover candidates from a description',
    description:
      'Each item takes one of two paths. With an `mpn`: a two-tier existence check — ' +
      'Tier 1 is the components catalog (authoritative; returns make + description), ' +
      'and for catalog misses Tier 2 confirms existence via a web search of trusted ' +
      'distributor/manufacturer/Octopart domains (source "web", no make/description). ' +
      'With `mpn` empty: the `description` is mined from web search for candidate part ' +
      'numbers, returned in `candidates` — these are UNVERIFIED leads ranked by how ' +
      'corroborated they are, never confirmed matches, and are weakest for passives ' +
      'whose part numbers are parametric encodings rather than searchable names. ' +
      '`results` is positional: one entry per request item, in the same order.',
    security: [{ bearerAuth: [] }],
    request: {
      body: jsonBody(mpnLookupSchema),
    },
    responses: {
      200: jsonResponse(
        'One result per request item, in request order',
        mpnLookupResponseSchema,
      ),
      400: errorResponse(
        'Invalid body: empty, over 500 items, an item with neither mpn nor ' +
          'description, or more than 25 description-only items',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      503: errorResponse('MPN lookup is not configured (no catalog and no web fallback)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
