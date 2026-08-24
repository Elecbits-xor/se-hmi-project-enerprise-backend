import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import { createFabProjectSchema, fabProjectSchema } from './fab.schema.js';
import {
  acceptedFabQuoteResultSchema,
  addFabQuoteSchema,
  customerFabQuoteListSchema,
  fabQuoteListSchema,
  fabQuoteOfferSchema,
  fabQuoteOrgSelectionSchema,
  setFabAcceptedQuoteSchema,
  setFabForwardedOfferSchema,
} from './fab.quotes.schema.js';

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

  // Customer: the compare list — every quoting org's forwarded offer + the accepted selection.
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/fab/projects/{projectId}/quotes',
    tags: ['PCB Fabrication'],
    summary: "List each org's forwarded quote for the project (customer compare list)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse(
        'Forwarded quotes + acceptedSelectionId',
        customerFabQuoteListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Fabrication project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Customer: accept one forwarded quote, or clear the choice (selectionId null). Owner-only.
  registry.registerPath({
    method: 'put',
    path: '/customer/orgs/{orgId}/fab/projects/{projectId}/quotes/selection',
    tags: ['PCB Fabrication'],
    summary:
      'Accept one forwarded quote or clear it (customer, owner); selectionId null clears',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setFabAcceptedQuoteSchema),
    },
    responses: {
      200: jsonResponse(
        'The accepted selection (null if cleared)',
        acceptedFabQuoteResultSchema,
      ),
      400: errorResponse('Invalid id, or the selection has no forwarded offer'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner of the organization'),
      404: errorResponse('Project or selection not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the org lists its own offers on a project (team's + owner's) to choose one to forward.
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/fab/projects/{projectId}/quotes',
    tags: ['PCB Fabrication'],
    summary:
      "List the vendor org's offers on a project (team's + own) with the forwarded pick",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse("The org's offers + forwardedOfferId", fabQuoteListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of this org'),
      404: errorResponse('Fabrication project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: a vendor member adds their quote (offer) to a customer's fab project.
  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/fab/projects/{projectId}/quotes',
    tags: ['PCB Fabrication'],
    summary: "Add the caller's quote (offer) to a customer's fab project (vendor)",
    description:
      'Identified by the fixed cost parameters (`costBreakdown`); the backend derives ' +
      'subtotal (Σ params) and total (subtotal + GST). One offer per member.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(addFabQuoteSchema),
    },
    responses: {
      201: jsonResponse('The created offer', fabQuoteOfferSchema),
      400: errorResponse('Validation error or non-positive total'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of this org'),
      404: errorResponse('Fabrication project not found'),
      409: errorResponse('You already have a quote for this project (modify instead)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the vendor org's admin/owner sets/clears which of its offers is forwarded.
  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/fab/projects/{projectId}/quotes/selection',
    tags: ['PCB Fabrication'],
    summary:
      "Set or clear the org's forwarded offer (vendor, admin/owner); offerId null un-forwards",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setFabForwardedOfferSchema),
    },
    responses: {
      200: jsonResponse('The org forwarded selection', fabQuoteOrgSelectionSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member, or insufficient role'),
      404: errorResponse('Project or offer not found'),
      409: errorResponse('The customer has accepted this quote (locked)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the offer's AUTHOR modifies their own offer (not owners/admins).
  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/fab/projects/{projectId}/quotes/{offerId}',
    tags: ['PCB Fabrication'],
    summary: 'Modify a fab offer — only the member who created it (vendor)',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
        offerId: z.string().uuid(),
      }),
      body: jsonBody(addFabQuoteSchema),
    },
    responses: {
      200: jsonResponse('The updated offer', fabQuoteOfferSchema),
      400: errorResponse('Validation error, invalid id, or non-positive total'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the offer author'),
      404: errorResponse('Project or offer not found'),
      409: errorResponse('The customer has accepted this quote (locked)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
