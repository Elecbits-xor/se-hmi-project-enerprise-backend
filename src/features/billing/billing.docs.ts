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

/** OpenAPI registration for the billing profile + shipping address routes. */
export const registerBillingDocs = (registry: OpenAPIRegistry): void => {
  // --- Billing profiles -----------------------------------------------------
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/billing-profiles',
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
    path: '/customer/orgs/{orgId}/billing-profiles',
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
    path: '/customer/orgs/{orgId}/billing-profiles/{id}',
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
    path: '/customer/orgs/{orgId}/billing-profiles/{id}',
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
    path: '/customer/orgs/{orgId}/billing-profiles/{id}',
    tags: ['Billing'],
    summary: 'Delete a billing profile',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid id'),
      404: errorResponse('Billing profile not found'),
      ...authErrors,
    },
  });

  // --- Shipping addresses ---------------------------------------------------
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/addresses',
    tags: ['Billing'],
    summary: 'Create a shipping address',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createAddressSchema) },
    responses: {
      201: jsonResponse('Created', addressSchema),
      400: errorResponse('Invalid request body'),
      ...authErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/addresses',
    tags: ['Billing'],
    summary: "List the org's shipping addresses",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: { 200: jsonResponse('Addresses', addressListSchema), ...authErrors },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/addresses/{id}',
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
    path: '/customer/orgs/{orgId}/addresses/{id}',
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
    path: '/customer/orgs/{orgId}/addresses/{id}',
    tags: ['Billing'],
    summary: 'Delete a shipping address',
    security: [{ bearerAuth: [] }],
    request: { params: orgIdParam },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid id'),
      404: errorResponse('Address not found'),
      ...authErrors,
    },
  });
};
