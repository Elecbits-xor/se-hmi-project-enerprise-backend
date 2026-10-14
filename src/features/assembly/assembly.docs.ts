import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  acceptedQuoteResultSchema,
  addAssemblyQuoteSchema,
  assemblyQuoteListSchema,
  assemblyQuoteOfferSchema,
  assemblyQuoteOrgSelectionSchema,
  customerQuoteListSchema,
  setAcceptedQuoteSchema,
  setForwardedOfferSchema,
} from './assembly.quotes.schema.js';
import {
  assemblyProjectSchema,
  createAssemblyProjectSchema,
  ownAssemblyProjectSchema,
} from './assembly.schema.js';
import { sourcingTimelineSchema } from '../sourcing/sourcing.schema.js';

// Shared by both create routes, which run the same service.
const AUTO_SOURCING_NOTE =
  "The project's RFQ is shared with elecbits in the create transaction. After it commits, the " +
  "project is copied into elecbits' customer portal and the copy's RFQ is sent to GHP. GHP's " +
  'instant rate-card price is stored on the copy as its quote and forwarded, then mirrored ' +
  "onto this project as elecbits' quote and forwarded to the customer. These steps are " +
  'best-effort: if they fail, the create still succeeds and elecbits can copy or quote by ' +
  'hand. The response is the customer project only; read the quote from the quotes endpoint.';

/** OpenAPI registration for the assembly project routes. */
export const registerAssemblyDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/assembly/projects',
    tags: ['PCB Assembly'],
    summary: 'Create a PCB-assembly project from already-uploaded files',
    description: AUTO_SOURCING_NOTE,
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
    description: AUTO_SOURCING_NOTE,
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
      200: jsonResponse('Assembly project', ownAssemblyProjectSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Assembly project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // The project timeline, on both portals: the platform reads the customer's as-is. The vendor's
  // own journey is the RFQ router's, documented with component sourcing.
  for (const portal of ['customer', 'platform'] as const) {
    registry.registerPath({
      method: 'get',
      path:
        portal === 'customer'
          ? '/customer/orgs/{orgId}/assembly/projects/{projectId}/timeline'
          : '/platform/organizations/{orgId}/assembly/projects/{projectId}/timeline',
      tags: ['PCB Assembly'],
      summary:
        portal === 'customer'
          ? 'Where the project stands — quote, RFQ, PO/PI, payment, dispatch, inward, quality'
          : "A customer's assembly project timeline — god-mode",
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      },
      responses: {
        200: jsonResponse(
          'The project rail and the journey of every vendor on it',
          sourcingTimelineSchema,
        ),
        400: errorResponse('Invalid organization or project id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse(
          portal === 'customer' ? 'Not a member of the org' : 'Not a platform member',
        ),
        404: errorResponse('Assembly project not found'),
        default: errorResponse('Unexpected error'),
      },
    });
  }

  // Customer: the compare list — every quoting org's forwarded offer + the accepted selection.
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/assembly/projects/{projectId}/quotes',
    tags: ['PCB Assembly'],
    summary: "List each org's forwarded quote for the project (customer compare list)",
    description:
      'Each forwarded offer carries the quoting org, the price and the priced cost lines. ' +
      'A line shows `quotedUnitPrice` and `quotedAmount` (= quantity × quotedUnitPrice, exact), ' +
      'its frozen unit and packaging, and its HSN/SAC. It does NOT carry the selling ' +
      'side’s `sourcedUnitCost`, `landedUnitCost` or `marginBps`: this response is ' +
      'built from an allowlist, so a field added to the vendor shape does not appear here ' +
      'by default.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse(
        'Forwarded quotes + acceptedSelectionId',
        customerQuoteListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Assembly project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Customer: accept one forwarded quote, or clear the choice (selectionId null). Owner-only.
  registry.registerPath({
    method: 'put',
    path: '/customer/orgs/{orgId}/assembly/projects/{projectId}/quotes/selection',
    tags: ['PCB Assembly'],
    summary:
      'Accept one forwarded quote or clear it (customer, owner); selectionId null clears',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setAcceptedQuoteSchema),
    },
    responses: {
      200: jsonResponse(
        'The accepted selection (null if cleared)',
        acceptedQuoteResultSchema,
      ),
      400: errorResponse('Invalid id, or the selection has no forwarded offer'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner of the organization'),
      404: errorResponse('Project or selection not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): a platform member adds their quote (offer) to an assembly project.
  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/assembly/projects/{projectId}/quotes',
    tags: ['PCB Assembly'],
    summary: "Add the caller's quote (offer) to an assembly project — god-mode",
    description:
      'Margin and tax code are PER COST LINE, not per offer. For each line the server resolves ' +
      '`uomId` / `packagingId` against the global catalogues and freezes the snapshots, then derives ' +
      '`landedUnitCost` (= `sourcedUnitCost`; assembly applies no MCMA uplifts) and ' +
      '`quotedUnitPrice` = landed × (1 + marginBps/10000), rounded half-up ONCE, on the unit. ' +
      'The offer total is Σ quantity × quotedUnitPrice, so a line multiplies out exactly. ' +
      'Only the quoted figures reach the customer — `sourcedUnitCost`, `landedUnitCost` and ' +
      '`marginBps` are vendor-only. Totals are never accepted from the client. A retired or ' +
      'unknown UOM or packaging is a 400.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(addAssemblyQuoteSchema),
    },
    responses: {
      201: jsonResponse('The created offer', assemblyQuoteOfferSchema),
      400: errorResponse(
        'Validation error, non-positive total, or board count exceeds project',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization or assembly project not found'),
      409: errorResponse('You already have a quote for this project (modify instead)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): an org admin/owner sets/clears which of its offers is forwarded.
  registry.registerPath({
    method: 'put',
    path: '/platform/organizations/{orgId}/assembly/projects/{projectId}/quotes/selection',
    tags: ['PCB Assembly'],
    summary:
      "Set or clear the org's forwarded offer — god-mode (admin/owner); offerId null un-forwards",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setForwardedOfferSchema),
    },
    responses: {
      200: jsonResponse('The org forwarded selection', assemblyQuoteOrgSelectionSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member, or insufficient role'),
      404: errorResponse('Organization, project, or offer not found'),
      409: errorResponse('The customer has accepted this quote (locked)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the org lists its own offers on a project (team's + owner's) to choose one to forward.
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/assembly/projects/{projectId}/quotes',
    tags: ['PCB Assembly'],
    summary:
      "List the vendor org's offers on a project (team's + own) with the forwarded pick",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse("The org's offers + forwardedOfferId", assemblyQuoteListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of this org'),
      404: errorResponse('Assembly project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: a vendor member adds their quote to a customer's assembly project.
  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/assembly/projects/{projectId}/quotes',
    tags: ['PCB Assembly'],
    summary: "Add the caller's quote (offer) to a customer's assembly project (vendor)",
    description:
      'Margin and tax code are PER COST LINE, not per offer. For each line the server resolves ' +
      '`uomId` / `packagingId` against the global catalogues and freezes the snapshots, then derives ' +
      '`landedUnitCost` (= `sourcedUnitCost`; assembly applies no MCMA uplifts) and ' +
      '`quotedUnitPrice` = landed × (1 + marginBps/10000), rounded half-up ONCE, on the unit. ' +
      'The offer total is Σ quantity × quotedUnitPrice, so a line multiplies out exactly. ' +
      'Only the quoted figures reach the customer — `sourcedUnitCost`, `landedUnitCost` and ' +
      '`marginBps` are vendor-only. Totals are never accepted from the client. A retired or ' +
      'unknown UOM or packaging is a 400.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(addAssemblyQuoteSchema),
    },
    responses: {
      201: jsonResponse('The created offer', assemblyQuoteOfferSchema),
      400: errorResponse(
        'Validation error, non-positive total, or board count exceeds project',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of this org'),
      404: errorResponse('Assembly project not found'),
      409: errorResponse('You already have a quote for this project (modify instead)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the offer's AUTHOR modifies their own offer (not owners/admins).
  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/assembly/projects/{projectId}/quotes/{offerId}',
    tags: ['PCB Assembly'],
    summary: 'Modify an assembly offer — only the member who created it (vendor)',
    description:
      'Margin and tax code are PER COST LINE, not per offer. For each line the server resolves ' +
      '`uomId` / `packagingId` against the global catalogues and freezes the snapshots, then derives ' +
      '`landedUnitCost` (= `sourcedUnitCost`; assembly applies no MCMA uplifts) and ' +
      '`quotedUnitPrice` = landed × (1 + marginBps/10000), rounded half-up ONCE, on the unit. ' +
      'The offer total is Σ quantity × quotedUnitPrice, so a line multiplies out exactly. ' +
      'Only the quoted figures reach the customer — `sourcedUnitCost`, `landedUnitCost` and ' +
      '`marginBps` are vendor-only. Totals are never accepted from the client. A retired or ' +
      'unknown UOM or packaging is a 400.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({
        orgId: z.string().uuid(),
        projectId: z.string().uuid(),
        offerId: z.string().uuid(),
      }),
      body: jsonBody(addAssemblyQuoteSchema),
    },
    responses: {
      200: jsonResponse('The updated offer', assemblyQuoteOfferSchema),
      400: errorResponse(
        'Validation error, invalid id, non-positive total, or board count exceeds project',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the offer author'),
      404: errorResponse('Project or offer not found'),
      409: errorResponse('The customer has accepted this quote (locked)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Vendor: the vendor org's admin/owner sets/clears which of its offers is forwarded.
  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/assembly/projects/{projectId}/quotes/selection',
    tags: ['PCB Assembly'],
    summary:
      "Set or clear the org's forwarded offer (vendor, admin/owner); offerId null un-forwards",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setForwardedOfferSchema),
    },
    responses: {
      200: jsonResponse('The org forwarded selection', assemblyQuoteOrgSelectionSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member, or insufficient role'),
      404: errorResponse('Project or offer not found'),
      409: errorResponse('The customer has accepted this quote (locked)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
