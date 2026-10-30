import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  customerAssemblySopListSchema,
  issueAssemblySopSchema,
  saveAssemblySopSchema,
  vendorAssemblySopResponseSchema,
  vendorAssemblySopSchema,
} from './boxbuild.sop.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/assembly-sop';
const CUSTOMER_PATH =
  '/customer/orgs/{orgId}/boxbuild/projects/{projectId}/assembly-sops';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

const TAGS = ['Box Build'];
const SECURITY = [{ bearerAuth: [] }];

// The gate every vendor SOP route shares, documented once.
const gateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
  default: errorResponse('Unexpected error'),
};
// Issue and withdraw are the org putting a document in front of the customer: owner-only.
const ownerGateErrors = {
  ...gateErrors,
  403: errorResponse(
    'Not an owner of this vendor org (issuing is owner-only, as forwarding a quote is), or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
};
// Taking the SOP back stays open once the relationship has ended, so no RFQ_ACCESS_REVOKED.
const RETRACT_NOTE =
  'Allowed after the customer relationship has ended: a vendor can always take its own SOP ' +
  'back from the customer, as long as the project was shared with it.';
const PROJECT_404 = 'Project not shared with this vendor, or not a box build project';
const SOP_404 = `${PROJECT_404}, or this org has no SOP on it (BOXBUILD_SOP_NOT_FOUND)`;

/**
 * Swagger for box build assembly SOPs — the vendor's manufacturing SOP for a project (working copy,
 * issue, withdraw) and the customer's read of the issued copies. Kept apart from the quote and
 * costing docs: the SOP shares their gate, not their resources.
 */
export const registerBoxBuildSopDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: "Get the vendor org's assembly SOP on a box build project",
    description:
      "The org's one SOP on the project: its working copy whole (`data`, an " +
      '`AssemblySopDocument`), the revision a save must send back as `expectedRevision`, and ' +
      'where the issued copy stands — `issuedRevision`, `issuedAt`, `issuedBy`, and ' +
      '`hasUnissuedChanges` (true when nothing is issued yet or the SOP was saved since). ' +
      '`sop` is null while the org has none. Gated by the RFQ share, as the quote routes are; ' +
      "the requirements need not be submitted. Only the caller org's own SOP is returned.",
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse("The org's SOP, or null", vendorAssemblySopResponseSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse(PROJECT_404),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: 'Save the assembly SOP working copy whole (create or replace)',
    description:
      'Stores `data` as the working copy: the first save creates the SOP at revision 1 (201), ' +
      'every later one replaces it as revision + 1 (200). `docCode` follows ' +
      '`data.document.code`. With `expectedRevision`, the save only applies over that revision: ' +
      'otherwise it is refused (409 BOXBUILD_SOP_STALE) with the stored revision in ' +
      '`details.revision` (null when the SOP is gone); without it the save replaces whatever is ' +
      'stored. The issued copy is never touched — the customer keeps it until the next issue. ' +
      'Every object in the document is strict and every string, list and number bounded ' +
      '(strings ≤ 4000 chars; steps ≤ 200, phases ≤ 20, photos ≤ 24 as png/jpeg/webp base64 ' +
      'data URLs ≤ 800,000 chars each; PFMEA, tooling, ramp, open points, build structure and ' +
      "traceability links ≤ 200 rows; a step's lists and every other list ≤ 50, the header " +
      'lists ≤ 20), and the ids inside it must resolve (step phases, test-gate and profile step ' +
      'ids, traceability edges, parts order). An object missing required keys is one issue ' +
      'naming them (`missing id, phase`), and a list over its bound one issue, before any of its ' +
      'items is read. The body limit is `ASSEMBLY_SOP_BODY_LIMIT` (3 MB by default), not the global ' +
      'one, and a body is read only once the caller is authenticated, holds the permission and ' +
      'has the project shared with its org (the 404 / 403 below come before any of it is read); ' +
      'it may hold at most 15,000 JSON values.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveAssemblySopSchema) },
    responses: {
      200: jsonResponse(
        'The working copy replaced, as a new revision',
        vendorAssemblySopSchema,
      ),
      201: jsonResponse('The SOP created at revision 1', vendorAssemblySopSchema),
      400: errorResponse(
        'Invalid project id, malformed JSON, or the body failed validation: `details.issues` lists up to 50 problems as { path, message } (paths like `data.steps.3.ct`, each clipped to 200 characters) and `details.total` counts them all',
      ),
      404: errorResponse(PROJECT_404),
      409: errorResponse(
        'The SOP moved on since `expectedRevision` was read, or is gone (BOXBUILD_SOP_STALE, details.revision)',
      ),
      413: errorResponse(
        'The body is larger than ASSEMBLY_SOP_BODY_LIMIT, or holds more than 15,000 JSON values or nests deeper than 12 levels (BODY_TOO_COMPLEX)',
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: "Delete the vendor org's assembly SOP (never while issued)",
    description:
      'Removes the SOP and its working copy. Refused while a copy is issued to the customer: ' +
      `withdraw it first. The history of the SOP is kept. ${RETRACT_NOTE}`,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid project id'),
      404: errorResponse(SOP_404),
      409: errorResponse(
        'A copy is issued to the customer (BOXBUILD_SOP_ISSUED, details.issuedRevision)',
      ),
      ...gateErrors,
      403: errorResponse('Not a vendor member of this org, or lacking the permission'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/issue`,
    tags: TAGS,
    summary: 'Issue the assembly SOP to the customer (owner)',
    description:
      'Copies the working copy as it stands — document, title and revision — to the issued copy ' +
      'the customer reads, replacing any earlier issue; `issuedAt` is now. Issuing the revision ' +
      'already issued re-dates it. The body is optional: `{ expectedRevision }` names the ' +
      'revision the owner reviewed, and the issue is refused when the SOP has been saved since ' +
      '(409 BOXBUILD_SOP_STALE) instead of issuing a revision nobody looked at. With no body, ' +
      'or `{}`, the current revision is issued.',
    security: SECURITY,
    request: {
      params: projectParams,
      body: {
        required: false,
        content: { 'application/json': { schema: issueAssemblySopSchema } },
      },
    },
    responses: {
      200: jsonResponse(
        'The SOP, now issued at its current revision',
        vendorAssemblySopSchema,
      ),
      400: errorResponse('Invalid project id, or the body failed validation'),
      404: errorResponse(SOP_404),
      409: errorResponse(
        'The SOP has been saved since `expectedRevision` (BOXBUILD_SOP_STALE, details.revision)',
      ),
      ...ownerGateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/withdraw`,
    tags: TAGS,
    summary: 'Withdraw the issued assembly SOP from the customer (owner)',
    description:
      "Clears the issued copy: the customer no longer sees this vendor's SOP. The working copy is " +
      `kept. No body (an empty JSON object is accepted). ${RETRACT_NOTE}`,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The SOP, no longer issued', vendorAssemblySopSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse(SOP_404),
      409: errorResponse('Nothing is issued to withdraw (BOXBUILD_SOP_NOT_ISSUED)'),
      ...gateErrors,
      403: errorResponse(
        'Not an owner of this vendor org (withdrawing is owner-only, as issuing is)',
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: CUSTOMER_PATH,
    tags: TAGS,
    summary:
      'List the assembly SOPs vendors have issued on a box build project (customer)',
    description:
      "One entry per vendor org with an issued SOP on the caller org's project, newest issue " +
      'first: the vendor org, and the issued copy as it was issued — its title, `docCode`, ' +
      '`revision` and document. Never a working copy, and nothing a vendor saved since its last ' +
      'issue; a withdrawn SOP is not listed. Read with the same permission as the forwarded ' +
      'quotes.',
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The issued SOPs', customerAssemblySopListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization, or lacking the permission'),
      404: errorResponse('Box build project not found for this organization'),
      default: errorResponse('Unexpected error'),
    },
  });
};
