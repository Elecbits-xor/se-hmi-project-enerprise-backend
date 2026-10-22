import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  actForCustomerQuery,
  errorResponse,
  jsonBody,
  jsonResponse,
} from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createFabProjectSchema,
  fabProjectSchema,
  ownFabProjectSchema,
} from './fab.schema.js';
import {
  acceptedFabQuoteResultSchema,
  addFabQuoteSchema,
  customerFabQuoteListSchema,
  fabQuoteListSchema,
  fabQuoteOfferSchema,
  fabQuoteOrgSelectionSchema,
  refreshFabQuotesResultSchema,
  setFabAcceptedQuoteSchema,
  setFabForwardedOfferSchema,
} from './fab.quotes.schema.js';
import { sourcingTimelineSchema } from '../sourcing/sourcing.schema.js';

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
    summary: 'Create a PCB-fabrication project and source it through elecbits',
    description:
      'Creates the project from an already-uploaded Gerber archive. The RFQ is shared with ' +
      'the platform vendor (elecbits) as part of the create, and the project is then copied ' +
      "into that vendor's own customer portal, the copy's RFQ sent to JLCPCB, and the copy " +
      "priced against JLCPCB's API as JLCPCB's own forwarded quote. The customer's project " +
      'gets no API price of its own: its quote arrives when elecbits forwards one. That ' +
      'sourcing step is best-effort and invisible to the caller: a failure is logged, never ' +
      'returned, and the copy is never named in this response.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: actForCustomerQuery,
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
      200: jsonResponse('Fabrication project', ownFabProjectSchema),
      400: errorResponse('Invalid id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Fabrication project not found'),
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
          ? '/customer/orgs/{orgId}/fab/projects/{projectId}/timeline'
          : '/platform/organizations/{orgId}/fab/projects/{projectId}/timeline',
      tags: ['PCB Fabrication'],
      summary:
        portal === 'customer'
          ? 'Where the project stands — quote, RFQ, PO/PI, payment, dispatch, inward, quality'
          : "A customer's fabrication project timeline — god-mode",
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
        404: errorResponse('Fabrication project not found'),
        default: errorResponse('Unexpected error'),
      },
    });
  }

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
      '`costBreakdown` is an ARRAY of priced lines, the same shape assembly and box build use. ' +
      'For each line the server resolves `uomId` / `packagingId` against the global catalogues ' +
      'and freezes the snapshots, then runs the MCMA chain per unit: ' +
      'sourcedUnitCost + freight + insurance = the assessable (CIF) value, + antiDumpingDuty ' +
      '(a rate ON that value), + inland (the domestic leg, added AFTER the duty because it is ' +
      'not dutiable) = `landedUnitCost`, then ' +
      '× (1 + marginBps/10000) = `quotedUnitPrice`, rounded half-up ONCE at the end. ' +
      'The offer subtotal is Σ quantity × quotedUnitPrice, and `taxRateBps` is applied to that ' +
      'subtotal once — a fabrication job is invoiced as a single supply, so the tax is not per ' +
      'line. ONE CURRENCY throughout: whatever a provider priced in, the uplifts apply in that ' +
      'same currency; converting is a separate decision taken at order time. Totals are never ' +
      'accepted from the client. One offer per member. A retired or unknown UOM or packaging ' +
      'is a 400.',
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

  // Vendor (platform only): re-fetch the external providers' prices for an existing project.
  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/fab/projects/{projectId}/quotes/refresh',
    tags: ['PCB Fabrication'],
    summary: "Re-fetch the board houses' prices for a project (platform vendor only)",
    description:
      'Providers are asked automatically once, when the project is created. This asks again — ' +
      'for a provider that was down, rate-limited, or refusing a spec that has since been ' +
      'corrected. It re-runs the same path as create: the board is re-priced FROM THE STORED ' +
      'PROJECT (the request carries no spec, so this cannot be used to price a different board), ' +
      'each provider lands as either an offer or a recorded attempt, and the cheapest of the ' +
      "run becomes the platform org's forwarded pick. Nothing is overwritten — a board that " +
      'failed and then priced reads as both rows, in order. ' +
      'Only the platform vendor may call it, because the offers it produces are attributed to ' +
      'that org. `priced: 0` with a 200 is an ordinary outcome: the providers answered and ' +
      'would not quote this board. `forwarded: false` with `priced > 0` means the customer has ' +
      'already ACCEPTED the current pick — the new prices are stored but the forwarded offer is ' +
      'left alone, because moving it would swap the offer out from under a quote they have ' +
      'committed to. Release the acceptance and refresh again to move it.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('What the run produced', refreshFabQuotesResultSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member, or not the platform vendor'),
      404: errorResponse('Fabrication project not found, or not shared with this vendor'),
      409: errorResponse('No providers configured, or the platform org is not seeded'),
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
