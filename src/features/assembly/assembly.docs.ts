import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  addAssemblyQuoteSchema,
  assemblyQuoteOfferSchema,
  assemblyQuoteOrgSelectionSchema,
  forwardAssemblyQuoteSchema,
} from './assembly.quotes.schema.js';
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

  // Platform (god-mode): a platform member adds their quote (offer) to an assembly project.
  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/assembly/projects/{projectId}/quotes',
    tags: ['PCB Assembly'],
    summary: "Add the caller's quote (offer) to an assembly project — god-mode",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(addAssemblyQuoteSchema),
    },
    responses: {
      201: jsonResponse('The created offer', assemblyQuoteOfferSchema),
      400: errorResponse('Validation error or non-positive total'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or assembly project not found'),
      409: errorResponse('You already have a quote for this project (modify instead)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): an org admin/owner forwards one of its team's offers to the client.
  registry.registerPath({
    method: 'put',
    path: '/platform/organizations/{orgId}/assembly/projects/{projectId}/quotes/forward',
    tags: ['PCB Assembly'],
    summary:
      "Forward one of the org's team offers to the client — god-mode (admin/owner)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(forwardAssemblyQuoteSchema),
    },
    responses: {
      200: jsonResponse('The org forwarded selection', assemblyQuoteOrgSelectionSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member, or insufficient role'),
      404: errorResponse('Organization, project, or offer not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: a vendor member adds their quote to a customer's assembly project.
  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/assembly/projects/{projectId}/quotes',
    tags: ['PCB Assembly'],
    summary: "Add the caller's quote (offer) to a customer's assembly project (vendor)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(addAssemblyQuoteSchema),
    },
    responses: {
      201: jsonResponse('The created offer', assemblyQuoteOfferSchema),
      400: errorResponse('Validation error or non-positive total'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of this org'),
      404: errorResponse('Assembly project not found'),
      409: errorResponse('You already have a quote for this project (modify instead)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the vendor org's admin/owner forwards one of its team's offers to the client.
  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/assembly/projects/{projectId}/quotes/forward',
    tags: ['PCB Assembly'],
    summary: "Forward one of the org's team offers to the client (vendor, admin/owner)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(forwardAssemblyQuoteSchema),
    },
    responses: {
      200: jsonResponse('The org forwarded selection', assemblyQuoteOrgSelectionSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member, or insufficient role'),
      404: errorResponse('Project or offer not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
