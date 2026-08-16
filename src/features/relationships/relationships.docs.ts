import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { listVendorsQuerySchema, vendorListSchema } from './relationships.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });

/** OpenAPI registration for the customer-side relationship routes (the vendor list). */
export const registerRelationshipsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/vendors',
    tags: ['Vendors'],
    summary: "List the customer's vendors (search, status filter, paged)",
    description:
      'Vendors this org sources from. Omit `status` to list every current vendor ' +
      "(all but 'removed'); pass one to narrow to a lifecycle state.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listVendorsQuerySchema },
    responses: {
      200: jsonResponse('A page of vendors', vendorListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });
};
