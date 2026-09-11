import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { BOX_BUILD_LINE_KINDS } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  boxbuildQuoteListSchema,
  boxbuildQuoteOfferSchema,
  createBoxBuildQuoteOfferSchema,
  saveBoxBuildQuoteLineSchema,
  setBoxBuildForwardedOfferSchema,
  updateBoxBuildQuoteOfferSchema,
} from './boxbuild.quotes.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild';

const vendorProjectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

/**
 * Swagger for the vendor's box build quote endpoints. Kept apart from boxbuild.docs.ts, which
 * documents the customer's requirement-gathering routes, so the two faces of the feature can
 * change independently.
 */
export const registerBoxBuildQuotesDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes`,
    tags: ['Box Build'],
    summary:
      "List the vendor org's box build offers with their saved categories and the forwarded pick",
    description:
      "Every offer the vendor org has on the project (its team members' and the owner's), each " +
      'with the categories saved so far in sheet order and `missingLineKinds` — an offer can be ' +
      'forwarded only once that list is empty. Money is a 2dp decimal string. Only the ' +
      "caller's own org's offers are returned.",
    security: [{ bearerAuth: [] }],
    request: { params: vendorProjectParams },
    responses: {
      200: jsonResponse(
        "The org's offers with lines and missing categories, plus forwardedOfferId",
        boxbuildQuoteListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared with this vendor, or not a box build project',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes`,
    tags: ['Box Build'],
    summary: "Create the caller's box build offer header (vendor)",
    description:
      "Creates the calling member's offer on a customer's box build: currency, one tax rate for " +
      'the whole sheet, and an optional note. No categories yet — they are saved one at a time ' +
      'afterwards — so every total starts at "0.00" and all eight categories are in ' +
      '`missingLineKinds`. `totalUnits` and `boardsCount` are copied from the project. One offer ' +
      'per member, and only once the customer has submitted the requirements.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams,
      body: jsonBody(createBoxBuildQuoteOfferSchema),
    },
    responses: {
      201: jsonResponse(
        'The created offer — no lines yet, all eight categories missing',
        boxbuildQuoteOfferSchema,
      ),
      400: errorResponse('Invalid project id, or the body failed validation'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared with this vendor, or not a box build project',
      ),
      409: errorResponse(
        'Requirements not submitted yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED), or the caller already has an offer on this project (BOXBUILD_QUOTE_EXISTS)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes/selection`,
    tags: ['Box Build'],
    summary:
      "Forward one of the org's box build offers to the customer, or withdraw it (vendor, owner)",
    description:
      "`offerId` forwards that offer — or switches the org's forward to it; `null` withdraws. " +
      'Only a complete offer can be forwarded: all eight categories saved (one saved at "0.00" ' +
      "counts), otherwise 400 with `details.missing`. Forwarding sets the org's RFQ status to " +
      '`submitted` and locks the offer against edits; withdrawing sets it back to `pending` and ' +
      'unlocks it. Once the customer has accepted the forward it can be neither switched nor ' +
      "withdrawn. Returns the org's quote list, as GET does.",
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams,
      body: jsonBody(setBoxBuildForwardedOfferSchema),
    },
    responses: {
      200: jsonResponse(
        "The org's offers and its forwarded pick after the change",
        boxbuildQuoteListSchema,
      ),
      400: errorResponse(
        'Invalid project id, the body failed validation, or the offer has categories not priced yet (BOXBUILD_QUOTE_INCOMPLETE, with details.missing)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not an owner of this vendor org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, or offer not found on this project for this org (BOXBUILD_QUOTE_NOT_FOUND)',
      ),
      409: errorResponse(
        "The customer has accepted the org's forward (BOXBUILD_QUOTE_ACCEPTED_LOCKED)",
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes/{offerId}`,
    tags: ['Box Build'],
    summary: 'Edit a box build offer header (vendor, author or org owner)',
    description:
      'Changes the offer header — `currency`, `taxRateBps`, `note`. Only the fields sent change; ' +
      'at least one is required, and `note: null` clears the note. The tax and total are ' +
      're-derived from the categories already saved, so a new tax rate reprices the sheet. ' +
      'Returns the whole updated offer. Only the offer author or an org owner may edit; a ' +
      'forwarded or accepted offer cannot be edited.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams.extend({ offerId: z.string().uuid() }),
      body: jsonBody(updateBoxBuildQuoteOfferSchema),
    },
    responses: {
      200: jsonResponse(
        'The updated offer, with every saved line and the re-derived totals',
        boxbuildQuoteOfferSchema,
      ),
      400: errorResponse(
        'Invalid id, the body failed validation or was empty, or the total is too large for a quote (BOXBUILD_QUOTE_AMOUNT_TOO_LARGE)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, the project is no longer shared with it (RFQ_ACCESS_REVOKED), or the caller is neither the author nor an org owner (BOXBUILD_QUOTE_NOT_AUTHOR)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, or offer not found on this project for this org (BOXBUILD_QUOTE_NOT_FOUND)',
      ),
      409: errorResponse(
        'The offer is forwarded to the customer (BOXBUILD_QUOTE_FORWARDED) or accepted (BOXBUILD_QUOTE_ACCEPTED_LOCKED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes/{offerId}/lines/{lineKind}`,
    tags: ['Box Build'],
    summary: 'Save one category of a box build offer (vendor, author or org owner)',
    description:
      'Creates or replaces one category of the offer. The server derives `costAmount` as ' +
      'Σ quantity × unitCost over `costBreakdown` (none = priced at nothing), `marginAmount` as ' +
      'cost × marginBps / 10000 rounded half-up, and re-derives the offer subtotal, tax and ' +
      'total from every saved line. Returns the whole updated offer. Only the offer author or an ' +
      'org owner may save; a forwarded or accepted offer cannot be edited.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams.extend({
        offerId: z.string().uuid(),
        lineKind: z.enum(BOX_BUILD_LINE_KINDS).openapi({
          description: 'The category being saved. Any other value is a 404.',
        }),
      }),
      body: jsonBody(saveBoxBuildQuoteLineSchema),
    },
    responses: {
      200: jsonResponse(
        'The updated offer, with every saved line and the new totals',
        boxbuildQuoteOfferSchema,
      ),
      400: errorResponse(
        'Invalid id, the body failed validation, or an amount is too large for a quote (BOXBUILD_QUOTE_AMOUNT_TOO_LARGE)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, the project is no longer shared with it (RFQ_ACCESS_REVOKED), or the caller is neither the author nor an org owner (BOXBUILD_QUOTE_NOT_AUTHOR)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, offer not found on this project for this org (BOXBUILD_QUOTE_NOT_FOUND), or unknown line kind',
      ),
      409: errorResponse(
        'The offer is forwarded to the customer (BOXBUILD_QUOTE_FORWARDED) or accepted (BOXBUILD_QUOTE_ACCEPTED_LOCKED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
