import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  saveDocumentIndexSchema,
  savedVendorRecordResponseSchema,
  saveSourcingRecordSchema,
  vendorRecordKindSchema,
  vendorRecordResponseSchema,
} from './boxbuild.vendorRecord.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/vendor-records';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
const kindParams = projectParams.extend({ kind: vendorRecordKindSchema });

const TAGS = ['Box Build'];
const SECURITY = [{ bearerAuth: [] }];

const gateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission (saving is owner-held unless delegated, as publishing the client quote is), or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
  default: errorResponse('Unexpected error'),
};
const PROJECT_404 = 'Project not shared with this vendor, or not a box build project';

const SAVE_DESCRIPTION =
  "Stores the org's record of this kind whole: the first save creates it at revision 1 (201), " +
  'every later one replaces it as revision + 1 (200). With `expectedRevision` the save only ' +
  'applies over that revision (409 BOXBUILD_VENDOR_RECORD_STALE with the stored revision in ' +
  '`details.revision`, null when there is none yet). The customer never reads it. The document ' +
  'is strict; strings are trimmed and bounded, links are https:// only. The body is read after ' +
  'the permission and RFQ-share checks, up to 4 MB and 100,000 JSON values.';

const saveResponses = {
  200: jsonResponse('The record replaced', savedVendorRecordResponseSchema),
  201: jsonResponse('The record created', savedVendorRecordResponseSchema),
  400: errorResponse(
    'Invalid project id or kind, malformed JSON, or the body failed validation: `details.issues` lists up to 50 problems as { path, message } and `details.total` counts them all',
  ),
  404: errorResponse(PROJECT_404),
  409: errorResponse(
    'The record moved on since `expectedRevision` was read (BOXBUILD_VENDOR_RECORD_STALE, details.revision)',
  ),
  413: errorResponse(
    'The body is larger than 4 MB (BODY_LIMIT) or holds too many values (BODY_TOO_COMPLEX)',
  ),
  ...gateErrors,
};

/**
 * Swagger for box build vendor records — the sourcing journey and the document index a vendor
 * keeps about a build it made. Vendor routes only: the customer has no read of them.
 */
export const registerBoxBuildVendorRecordDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${VENDOR_BASE}/{kind}`,
    tags: TAGS,
    summary: "Read the vendor org's record of a kind on a box build project",
    description:
      "The org's `sourcing` record (a `SourcingRecordV1`) or `documents` index (a " +
      '`DocumentIndexV1`) with its `revision` (sent back as `expectedRevision`), `updatedAt` and ' +
      '`updatedBy`; `record` is null before the first save. Gated by the RFQ share and the ' +
      "quote's view permission: it holds supplier names and prices.",
    security: SECURITY,
    request: { params: kindParams },
    responses: {
      200: jsonResponse("The org's record, or null", vendorRecordResponseSchema),
      400: errorResponse('Invalid project id or kind'),
      404: errorResponse(PROJECT_404),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/sourcing`,
    tags: TAGS,
    summary: 'Save the sourcing record (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`SourcingRecordV1\`: ≤ 16 \`facts\`; ≤ 40 ` +
      '`workstreams` (one per thing bought, with its supplier, status and ≤ 100 `events` — the ' +
      'quotes, orders, invoices, bills of entry and deliveries it produced, each with its ' +
      'number, date, quantity, amounts as the document states them, currency and link); ≤ 30 ' +
      'customs-cleared `imports` with their charges; ≤ 30 `clientOrders`; ≤ 40 `totals` of ' +
      'quoted against actual per cost head; ≤ 10 notes. Keys are unique per list, and event ' +
      'keys across the whole record.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveSourcingRecordSchema) },
    responses: saveResponses,
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/documents`,
    tags: TAGS,
    summary: 'Save the document index (owner)',
    description:
      `${SAVE_DESCRIPTION} \`data\` is a \`DocumentIndexV1\`: ≤ 10 \`roots\` (the folders ` +
      'it was taken from), ≤ 60 `categories` with unique keys, and ≤ 4,000 `documents`, each ' +
      "with its store id (unique), title, path, category (one of the index's), type, size, " +
      'date, link and whether the customer-facing record links it too.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveDocumentIndexSchema) },
    responses: saveResponses,
  });
};
