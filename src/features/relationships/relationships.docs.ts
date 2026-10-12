import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  customerListSchema,
  listPartnersQuerySchema,
  vendorDetailSchema,
  vendorListSchema,
  vendorRelationshipSchema,
} from './relationships.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const idParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const vendorParam = z.object({
  orgId: z.string().uuid(),
  vendorOrgId: z.string().uuid(),
});

/** OpenAPI registration for the customer-side relationship routes (the vendor list + remove). */
export const registerRelationshipsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/vendors',
    tags: ['Vendors'],
    summary: "List the customer's vendors (search, status filter, paged)",
    description:
      'The customer<->vendor links, live ones by default (`status` asks for removed ones). ' +
      'Each row carries `projectCount`: projects this org owns and has shared with that vendor ' +
      'for quoting. A vendor the org has invited but who has not accepted yet is NOT here — no ' +
      'relationship exists until accept; see `GET /customer/orgs/{orgId}/vendor-invites`.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listPartnersQuerySchema },
    responses: {
      200: jsonResponse('A page of vendors', vendorListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/vendors/{vendorOrgId}',
    tags: ['Vendors'],
    summary: "One vendor's detail (basics, services, KYC, certificates)",
    description:
      "A trimmed, customer-safe view of one of the caller's vendors: public company basics, " +
      'the services it offers, its KYC (`kycVerified`) and the current link state ' +
      '(`relationshipActive`, `connectedAt`), and per-certificate verified status (a certificate ' +
      'appears only when the vendor has that document on file; `verified` follows KYC). 404 if ' +
      'the caller has no link to this vendor.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorParam },
    responses: {
      200: jsonResponse('The vendor detail', vendorDetailSchema),
      400: errorResponse('Invalid vendor id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Vendor not found (no link to this vendor)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/vendors/{id}/remove',
    tags: ['Vendors'],
    summary: 'Remove a vendor — owner (soft-delete: status -> removed)',
    description:
      "Soft-delete: the relationship row stays (status becomes 'removed') so history " +
      'survives and a later re-invite reactivates it. Returns the updated vendor.',
    security: [{ bearerAuth: [] }],
    request: { params: idParam },
    responses: {
      200: jsonResponse('The removed vendor', vendorRelationshipSchema),
      400: errorResponse('Invalid vendor id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not an owner, or the default platform vendor (cannot be removed)',
      ),
      404: errorResponse('Vendor not found'),
      409: errorResponse('Vendor is already removed'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/customers',
    tags: ['Customers'],
    summary: "List the vendor's customers (search, status filter, paged)",
    description:
      "The mirror of the customer's vendor list — the same `org_relationships` rows read " +
      'from the vendor end. Each row carries `projectCount`: projects that customer owns and ' +
      'has shared with this org for quoting. An org appears here once a partner invite between ' +
      'the two was accepted; invites still awaiting a decision are under ' +
      '`GET /vendor/orgs/{orgId}/customer-invites`. Read-only: ending a link is the ' +
      "customer's action.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listPartnersQuerySchema },
    responses: {
      200: jsonResponse('A page of customers', customerListSchema),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      default: errorResponse('Unexpected error'),
    },
  });
};
