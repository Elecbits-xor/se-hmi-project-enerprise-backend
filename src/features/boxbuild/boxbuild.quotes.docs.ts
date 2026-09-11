import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  boxbuildQuoteListSchema,
  boxbuildQuoteOfferSchema,
  createBoxBuildQuoteOfferSchema,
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
};
