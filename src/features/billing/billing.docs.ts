import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  addressListSchema,
  addressSchema,
  billingProfileListSchema,
  billingProfileSchema,
  createAddressSchema,
  createBillingProfileSchema,
  listAddressesQuerySchema,
  updateAddressSchema,
  updateBillingProfileSchema,
} from './billing.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const orgIdParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

const authErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse('Not a member of the org'),
  default: errorResponse('Unexpected error'),
};

/**
 * OpenAPI registration for the billing profile + shipping address routes. Registered on BOTH the
 * customer and vendor portals — billing is org-level (one legal identity per company), and the
 * same router is mounted on both trees, so both faces manage the same records.
 */
export const registerBillingDocs = (registry: OpenAPIRegistry): void => {
  for (const portal of ['customer', 'vendor'] as const) {
    registerBillingPortalDocs(registry, portal);
  }
};

/** Register the billing paths under one portal prefix (`/customer` or `/vendor`). */
const registerBillingPortalDocs = (
  registry: OpenAPIRegistry,
  portal: 'customer' | 'vendor',
): void => {
  const base = `/${portal}/orgs/{orgId}`;
  // --- Billing profiles -----------------------------------------------------
  registry.registerPath({
    method: 'post',
    path: `${base}/billing-profiles`,
    tags: ['Billing'],
    summary: 'Create a billing profile',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createBillingProfileSchema) },
    responses: {
      201: jsonResponse('Created', billingProfileSchema),
      400: errorResponse('Invalid request body'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/billing-profiles`,
    tags: ['Billing'],
    summary: "List the org's billing profiles",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('Billing profiles', billingProfileListSchema),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/billing-profiles/{id}`,
    tags: ['Billing'],
    summary: 'Get a billing profile',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      200: jsonResponse('Billing profile', billingProfileSchema),
      400: errorResponse('Invalid id'),
      404: errorResponse('Billing profile not found'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${base}/billing-profiles/{id}`,
    tags: ['Billing'],
    summary: 'Update a billing profile',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam, body: jsonBody(updateBillingProfileSchema) },
    responses: {
      200: jsonResponse('Updated', billingProfileSchema),
      400: errorResponse('Invalid id or request body'),
      404: errorResponse('Billing profile not found'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${base}/billing-profiles/{id}`,
    tags: ['Billing'],
    summary: 'Delete a billing profile',
    description:
      'The default profile cannot be deleted — promote another to default first.',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid id'),
      404: errorResponse('Billing profile not found'),
      409: errorResponse('Cannot delete the default billing profile'),
      ...authErrors,
    },
  });

  // --- Shipping addresses ---------------------------------------------------
  registry.registerPath({
    method: 'post',
    path: `${base}/addresses`,
    tags: ['Billing'],
    summary: 'Create an address (shipping by default, or registered / facility)',
    description:
      "`type` defaults to 'shipping' (many allowed). 'registered' is the org's one " +
      "legal address — a second returns 409. 'facility' is where a site or a building " +
      'physically stands, which is what a plant or warehouse points at: many allowed, and ' +
      'kept apart from shipping so a plant gate does not turn up in a delivery-address ' +
      'picker. A factory that is also the GST place of business is the exception — record ' +
      "that one as 'registered'.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createAddressSchema) },
    responses: {
      201: jsonResponse('Created', addressSchema),
      400: errorResponse('Invalid request body'),
      409: errorResponse('Organization already has a registered address'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/addresses`,
    tags: ['Billing'],
    summary: "List the org's addresses (shipping + registered)",
    description: 'Optional `?type=shipping|registered` filter; omit for both.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: listAddressesQuerySchema },
    responses: {
      200: jsonResponse('Addresses', addressListSchema),
      400: errorResponse('Invalid query parameters'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/addresses/{id}`,
    tags: ['Billing'],
    summary: 'Get a shipping address',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      200: jsonResponse('Address', addressSchema),
      400: errorResponse('Invalid id'),
      404: errorResponse('Address not found'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${base}/addresses/{id}`,
    tags: ['Billing'],
    summary: 'Update a shipping address',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam, body: jsonBody(updateAddressSchema) },
    responses: {
      200: jsonResponse('Updated', addressSchema),
      400: errorResponse('Invalid id or request body'),
      404: errorResponse('Address not found'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${base}/addresses/{id}`,
    tags: ['Billing'],
    summary: 'Delete a shipping address',
    description:
      'The default address cannot be deleted — promote another to default first.',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid id'),
      404: errorResponse('Address not found'),
      409: errorResponse('Cannot delete the default address'),
      ...authErrors,
    },
  });
};
