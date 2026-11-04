import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  actForCustomerQuery,
  errorResponse,
  jsonBody,
  jsonResponse,
} from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  addSourcingQuotesResultSchema,
  addSourcingQuotesSchema,
  sourcingQuoteListSchema,
  sourcingQuoteOfferSchema,
  setSourcingForwardedOffersResultSchema,
  setSourcingForwardedOffersSchema,
  updateSourcingQuoteSchema,
} from './sourcing.vendor-quotes.schema.js';
import {
  createProjectSchema,
  ownProjectSchema,
  projectSchema,
  quotationsResponseSchema,
  selectionsResultSchema,
  generateMaterialCodesResponseSchema,
  setLineCategoryResponseSchema,
  setLineCategorySchema,
  setSelectionsSchema,
  sourcingTimelineSchema,
  editBomSchema,
  updateProjectSchema,
  vendorSourcingTimelineSchema,
  vendorTotalsSchema,
} from './sourcing.schema.js';

/**
 * OpenAPI registration for the sourcing routes.
 *
 * Every path is registered once per mounted segment, from ONE definition. There is one
 * segment now: `/component-sourcing` was kept alongside `/sourcing` so the frontend could
 * migrate on its own release, and that alias has been removed from the routers — the frontend
 * builds every sourcing URL from `/sourcing` and calls the old path nowhere.
 *
 * The loop stays because the shape is the point: one definition, so a second mount can never
 * drift from the first if one is ever needed again.
 *
 * The `tags` deliberately still read "Component Sourcing": a tag is what most client generators
 * turn into a class or namespace name, so changing it would rename the frontend's generated API
 * object for no benefit.
 */
const SOURCING_SEGMENTS = ['sourcing'] as const;

export const registerSourcingDocs = (registry: OpenAPIRegistry): void => {
  for (const segment of SOURCING_SEGMENTS) {
    registry.registerPath({
      method: 'post',
      path: `/customer/orgs/{orgId}/${segment}/projects`,
      tags: ['Component Sourcing'],
      summary: 'Create a project from an uploaded BOM',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid() }),
        query: actForCustomerQuery,
        body: jsonBody(createProjectSchema),
      },
      responses: {
        201: jsonResponse('Created', projectSchema),
        400: errorResponse('Invalid organization id or request body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org'),
        409: errorResponse('One or more BOM files not found or already linked'),
        default: errorResponse('Unexpected error'),
      },
    });

    // Platform (god-mode): an admin creates a CS project FOR the customer org in the path.
    registry.registerPath({
      method: 'post',
      path: `/platform/organizations/{orgId}/${segment}/projects`,
      tags: ['Component Sourcing'],
      summary: 'Create a component-sourcing project for a customer org — god-mode',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid() }),
        body: jsonBody(createProjectSchema),
      },
      responses: {
        201: jsonResponse('Created', projectSchema),
        400: errorResponse('Invalid organization id or request body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a platform member'),
        404: errorResponse('Organization not found'),
        409: errorResponse('One or more BOM files not found or already linked'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `/customer/orgs/{orgId}/${segment}/projects/{projectId}`,
      tags: ['Component Sourcing'],
      summary: 'Get a project',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      },
      responses: {
        200: jsonResponse('Project', ownProjectSchema),
        400: errorResponse('Invalid organization or project id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org'),
        404: errorResponse('Project not found'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `/customer/orgs/{orgId}/${segment}/projects/{projectId}`,
      tags: ['Component Sourcing'],
      summary: 'Rename a project or edit its description',
      description:
        'Changes only `name` and `description`; at least one must be present, and ' +
        '`description: null` clears it. Enabled for the platform vendor only ' +
        '(PROJECT_UPDATE_NOT_ENABLED). Refused once the RFQ has gone to any vendor other than ' +
        'the API distributors (PROJECT_SENT_TO_VENDOR) — DigiKey and Mouser do not lock it.',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
        body: jsonBody(updateProjectSchema),
      },
      responses: {
        200: jsonResponse('The project as it now stands', ownProjectSchema),
        400: errorResponse('Invalid ids, or a body that changes nothing'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse(
          'Not a member of the org, missing sourcing-project:update, or editing is not enabled ' +
            'for this org (PROJECT_UPDATE_NOT_ENABLED)',
        ),
        404: errorResponse('Project not found'),
        409: errorResponse(
          'The RFQ has gone to an ordinary vendor (PROJECT_SENT_TO_VENDOR)',
        ),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'put',
      path: `/customer/orgs/{orgId}/${segment}/projects/{projectId}/bom`,
      tags: ['Component Sourcing'],
      summary: "Save a project's edited BOM and rebuild its lines",
      description:
        "The BOM edit, in one transaction. Saves each sent file's `updatedBom` — the same rows " +
        "`PATCH /bom-files/{id}` takes, checked by the project's own BOM type and with " +
        'duplicate MPNs merged the same way — then deletes every line on the project and ' +
        'rebuilds them from all of its files, and sets `boardsCount` (forced to 1 for a ' +
        'non-electrical BOM). A file of the project left out keeps its saved BOM. The new lines ' +
        'go back to `pending` on an electrical BOM, so enrichment runs again; their old quotes ' +
        'are deleted with them.\n\n' +
        'Every check runs before anything is written, so a refusal saves nothing. Enabled for ' +
        'the platform vendor only (PROJECT_UPDATE_NOT_ENABLED). Refused once the RFQ has gone ' +
        'to an ordinary vendor (PROJECT_SENT_TO_VENDOR), once a PO has been raised with anyone, ' +
        'a distributor included, and not cancelled (PROJECT_PO_RAISED), while any line is ' +
        'still `pending` or `fetching` (PROJECT_LINES_NOT_SOURCED), for a file not on the ' +
        'project (BOM_FILE_NOT_ON_PROJECT), and when no line could be sourced from the result ' +
        '(PROJECT_BOM_EMPTY).',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
        body: jsonBody(editBomSchema),
      },
      responses: {
        200: jsonResponse('The project with its rebuilt lines', ownProjectSchema),
        400: errorResponse(
          'Invalid ids or body, a row missing its part number or item name for the ' +
            "project's BOM type, a file not on the project (BOM_FILE_NOT_ON_PROJECT), or no " +
            'line that could be sourced (PROJECT_BOM_EMPTY)',
        ),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse(
          'Not a member of the org, missing sourcing-project:update, or editing is not enabled ' +
            'for this org (PROJECT_UPDATE_NOT_ENABLED)',
        ),
        404: errorResponse('Project not found'),
        409: errorResponse(
          'The RFQ has gone to an ordinary vendor (PROJECT_SENT_TO_VENDOR), a PO has been ' +
            'raised (PROJECT_PO_RAISED), or a line is still being sourced ' +
            '(PROJECT_LINES_NOT_SOURCED)',
        ),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `/customer/orgs/{orgId}/${segment}/bom-files/{bomFileId}/quotations`,
      tags: ['Component Sourcing'],
      summary: "Poll a BOM file's quotations (progress + per-provider offers per line)",
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), bomFileId: z.string().uuid() }),
      },
      responses: {
        200: jsonResponse('Quotations progress and lines', quotationsResponseSchema),
        400: errorResponse('Invalid organization or BOM file id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'put',
      path: `/customer/orgs/{orgId}/${segment}/lines/{lineId}/category`,
      tags: ['Component Sourcing'],
      summary:
        "Set the category of a line's part that the automatic filing left under Other",
      description:
        'Places a part the automatic filing left under `Oth`, or corrects one it placed wrongly. ' +
        'An electrical line takes a component category, whether or not a distributor found its ' +
        'part; a mechanical or other-material line takes a mechanical, consumable, packing or ' +
        'enclosure category. Stored on the line, so it belongs to ' +
        'this project; the quotations screen shows it, and the part is filed under it when it ' +
        "arrives at IQC against this project. Refused once the part is in the org's inventory " +
        '(its code already prints a category).',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), lineId: z.string().uuid() }),
        body: jsonBody(setLineCategorySchema),
      },
      responses: {
        200: jsonResponse('The line and its category', setLineCategoryResponseSchema),
        400: errorResponse('Invalid organization or line id, or invalid body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org, or missing sourcing-project:create'),
        404: errorResponse('Line not found in the org (BOM_LINE_NOT_FOUND)'),
        409: errorResponse(
          'The part is already in inventory (COMPONENT_CATEGORY_IN_INVENTORY)',
        ),
        422: errorResponse(
          'Category unknown to the org (COMPONENT_CATEGORY_UNKNOWN) or not an active component category (COMPONENT_CATEGORY_NOT_FILABLE)',
        ),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `/customer/orgs/{orgId}/${segment}/projects/{projectId}/material-codes`,
      tags: ['Component Sourcing'],
      summary: "Mint the org's own part codes for this project's BOM lines",
      description:
        'Allocates a material code (IPN) for every line of the project that carries an MPN and ' +
        "has no part in this org's master yet — the same code a part receives when it is added " +
        'by hand or arrives at IQC, from the same per-org counter. Idempotent: a line whose MPN ' +
        'already resolves to a part is counted under `alreadyHadCode` and nothing is written, so ' +
        'pressing it twice mints nothing twice. A component is filed under the category chosen ' +
        'on its line, else the one its distributor category maps to, else its catalogue text, ' +
        'else `Oth`; a mechanical, consumable, packing or enclosure line is filed under its item ' +
        'type. Lines with no MPN are returned in `skippedNoMpn` and are never minted — identity ' +
        'here is the manufacturer part number, and without one a second press would mint a ' +
        'second code for the same part.',
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      },
      responses: {
        200: jsonResponse(
          'What the run did, line by line',
          generateMaterialCodesResponseSchema,
        ),
        400: errorResponse('Invalid organization or project id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org, or missing sourcing-project:create'),
        404: errorResponse('Project not found in the org (PROJECT_NOT_FOUND)'),
        500: errorResponse('The unit master is missing "Pieces" (UOM_PIECES_MISSING)'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'patch',
      path: `/customer/orgs/{orgId}/${segment}/projects/{projectId}/selections`,
      tags: ['Component Sourcing'],
      summary: "Accept (or clear) vendors' forwarded quotes across a project's lines",
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
        body: jsonBody(setSelectionsSchema),
      },
      responses: {
        200: jsonResponse(
          'Applied selections, with any skipped lines',
          selectionsResultSchema,
        ),
        400: errorResponse('Invalid id or request body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org'),
        404: errorResponse('Project not found'),
        default: errorResponse('Unexpected error'),
      },
    });
    registry.registerPath({
      method: 'get',
      path: `/customer/orgs/{orgId}/${segment}/projects/{projectId}/vendor-totals`,
      tags: ['Component Sourcing'],
      summary: "What each vendor's accepted lines come to — one row per PO to raise",
      security: [{ bearerAuth: [] }],
      request: {
        params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      },
      responses: {
        200: jsonResponse('Accepted totals per vendor', vendorTotalsSchema),
        400: errorResponse('Invalid organization or project id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of the org'),
        404: errorResponse('Project not found'),
        default: errorResponse('Unexpected error'),
      },
    });

    // One definition for both portals: the platform reads the customer's timeline as-is.
    // (The vendor's own timeline is on the RFQ router, registered once below the loop.)
    for (const portal of ['customer', 'platform'] as const) {
      registry.registerPath({
        method: 'get',
        path:
          portal === 'customer'
            ? `/customer/orgs/{orgId}/${segment}/projects/{projectId}/timeline`
            : `/platform/organizations/{orgId}/${segment}/projects/{projectId}/timeline`,
        tags: ['Component Sourcing'],
        summary:
          portal === 'customer'
            ? 'Where the project stands — quote, RFQ, PO/PI, payment, dispatch, inward, quality'
            : "A customer project's timeline — god-mode",
        security: [{ bearerAuth: [] }],
        request: {
          params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
        },
        responses: {
          200: jsonResponse(
            'The project rail and one track per seller',
            sourcingTimelineSchema,
          ),
          400: errorResponse('Invalid organization or project id'),
          401: errorResponse('Missing, invalid, or expired token'),
          403: errorResponse(
            portal === 'customer' ? 'Not a member of the org' : 'Not a platform member',
          ),
          404: errorResponse('Project not found'),
          default: errorResponse('Unexpected error'),
        },
      });
    }

    // --- Vendor portal: quoting a customer's BOM ------------------------------------------------
    // Every path is gated by the RFQ share (`resolveInvitedVendor`), so a 404 covers both "no such
    // project" and "not shared with you" — a vendor cannot probe for project ids.

    const vendorParams = z.object({
      orgId: z.string().uuid(),
      projectId: z.string().uuid(),
    });

    registry.registerPath({
      method: 'get',
      path: `/vendor/orgs/{orgId}/${segment}/projects/{projectId}/quotes`,
      tags: ['Component Sourcing'],
      summary: "The vendor's quoting grid for a project — its own offers only",
      security: [{ bearerAuth: [] }],
      request: { params: vendorParams },
      responses: {
        200: jsonResponse(
          'Quotable lines, with the offers this org has entered',
          sourcingQuoteListSchema,
        ),
        400: errorResponse('Invalid organization or project id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a vendor member of the org'),
        404: errorResponse('Project not found or not shared with this vendor'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `/vendor/orgs/{orgId}/${segment}/projects/{projectId}/quotes`,
      tags: ['Component Sourcing'],
      summary: "Bulk add or revise the caller's prices across BOM lines",
      security: [{ bearerAuth: [] }],
      request: { params: vendorParams, body: jsonBody(addSourcingQuotesSchema) },
      responses: {
        201: jsonResponse(
          'Offers written, with any skipped lines',
          addSourcingQuotesResultSchema,
        ),
        400: errorResponse(
          'Invalid id or body, or the quotes mix currencies (QUOTE_CURRENCY_MIXED)',
        ),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a vendor member of the org'),
        404: errorResponse('Project not found or not shared with this vendor'),
        409: errorResponse(
          "The currency differs from this vendor's other quotes on the project (VENDOR_CURRENCY_MISMATCH)",
        ),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'put',
      path: `/vendor/orgs/{orgId}/${segment}/projects/{projectId}/quotes/selection`,
      tags: ['Component Sourcing'],
      summary: 'Bulk forward or withdraw offers to the customer — org owner only',
      security: [{ bearerAuth: [] }],
      request: { params: vendorParams, body: jsonBody(setSourcingForwardedOffersSchema) },
      responses: {
        200: jsonResponse('Forwards applied', setSourcingForwardedOffersResultSchema),
        400: errorResponse('Invalid id or request body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not an owner of the vendor org'),
        404: errorResponse('Project not found or not shared with this vendor'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'put',
      path: `/vendor/orgs/{orgId}/${segment}/projects/{projectId}/quotes/{offerId}`,
      tags: ['Component Sourcing'],
      summary: 'Modify one offer — its author, or an org owner',
      security: [{ bearerAuth: [] }],
      request: {
        params: vendorParams.extend({ offerId: z.string().uuid() }),
        body: jsonBody(updateSourcingQuoteSchema),
      },
      responses: {
        200: jsonResponse('The updated offer', sourcingQuoteOfferSchema),
        400: errorResponse('Invalid id or request body'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not the offer author, and not an org owner'),
        404: errorResponse('Project or offer not found'),
        409: errorResponse(
          'The customer has accepted this quote (OFFER_ACCEPTED), or the currency differs from this ' +
            "vendor's other quotes on the project (VENDOR_CURRENCY_MISMATCH)",
        ),
        default: errorResponse('Unexpected error'),
      },
    });
  }

  // Outside the loop: the vendor reads its timeline off the RFQ router, which has one segment.
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/rfq/projects/{projectId}/timeline',
    tags: ['Component Sourcing'],
    summary:
      "This vendor's own journey on a shared sourcing, fab or assembly project — RFQ to inspection",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse("The vendor's own stages", vendorSourcingTimelineSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of the org, or the project is no longer shared (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse('Not shared with this vendor, or a box build'),
      default: errorResponse('Unexpected error'),
    },
  });
};
