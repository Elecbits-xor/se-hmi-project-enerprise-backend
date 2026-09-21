import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  boxbuildChangeRequestSchema,
  boxbuildProjectReviewsSchema,
  boxbuildSectionReviewSchema,
  boxbuildVendorReviewSchema,
  sectionReviewNoteSchema,
  updateChangeRequestSchema,
} from './boxbuild.reviews.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild';
const CUSTOMER_BASE = '/customer/orgs/{orgId}/boxbuild';

const vendorParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

const sectionParams = vendorParams.extend({
  sectionId: z
    .string()
    .uuid()
    .openapi({
      description:
        "One section's own id, as returned by GET .../review. The vendor addresses sections by " +
        'id rather than by name + board because it is acting on a list it just fetched.',
    }),
});

const changeRequestParams = sectionParams.extend({
  requestId: z.string().uuid(),
});

/**
 * The model in one paragraph, since every path below depends on it: a box build RFQ is shared
 * with SEVERAL vendors at once (elecbits is added the moment requirements are submitted), and
 * each of them reviews the SAME requirement set independently. A verdict is therefore held per
 * (vendor, section). The original spec is frozen at submission and only changes for a vendor when
 * the customer answers THAT vendor's change request with a copy of its own, so one vendor asking
 * for a change never invalidates another vendor's verdict or forwarded quote.
 */
const MODEL_NOTE =
  "One verdict per (vendor, section). Every vendor holding this project's RFQ reviews the same " +
  'requirement set independently, so approving a section here says nothing about what another ' +
  'vendor thinks of it. A section this vendor has not acted on reads as `pending_review` — that ' +
  'state is derived from the absence of a row, so a vendor invited late owes no backfill.';

const REOPEN_NOTE =
  'Requesting changes (or rejecting) is what lets the customer answer this vendor: the ' +
  'requirements are frozen after submission, so they save a copy of that section for THIS vendor ' +
  'only. The verdict then reads as out of date (`sectionChangedSinceReview`) until the vendor ' +
  'reviews the section again.';

const VERSION_NOTE =
  'The verdict is stamped with `reviewedVersion`, the version of this vendor’s spec it was given ' +
  'against — its own copy’s if the customer has answered one of its change requests, otherwise ' +
  'the original’s.';

export const registerBoxBuildReviewsDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${VENDOR_BASE}/projects/{projectId}/review`,
    tags: ['Box Build'],
    summary: "Review a shared box build's requirements (vendor)",
    description:
      "Every requirement section the customer saved, with its full payload, plus THIS vendor's " +
      `verdict and change requests on each. ${MODEL_NOTE} One call rather than sections + ` +
      'verdicts separately, because the review screen is a single list and two round-trips ' +
      'could show a verdict against a payload that has since been re-saved. Files named inside ' +
      `a payload are opened with GET ${VENDOR_BASE}/projects/{projectId}/files/{documentId}. ` +
      'Readable as soon as the project is shared; the write paths additionally require the ' +
      'requirements to have been submitted. `data` and `version` are THIS vendor’s spec: its own ' +
      'copy where the customer has answered one of its change requests (`hasOwnCopy`), the ' +
      'original otherwise. With a copy, `originalData` carries the original so the screen can show ' +
      'what changed. `review.sectionChangedSinceReview` is true when the spec has moved since the ' +
      'vendor last gave a verdict on it.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams },
    responses: {
      200: jsonResponse('Sections and this vendor’s review', boxbuildVendorReviewSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse('Project not shared with this vendor, or not a box build'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/sections/{sectionId}/approve`,
    tags: ['Box Build'],
    summary: 'Approve one requirement section (vendor)',
    description:
      'Marks the section `approved` for this vendor and clears any rejection note. Refused with ' +
      '400 while this vendor still has an OPEN change request on the section ' +
      '(BOXBUILD_REVIEW_OPEN_CHANGE_REQUESTS, with `details.open`): approving something you are ' +
      'simultaneously asking to be changed leaves the customer with an ask they cannot act on ' +
      'and a section they can no longer edit. Settle the request first — approve or reject it.',
    security: [{ bearerAuth: [] }],
    request: { params: sectionParams },
    responses: {
      200: jsonResponse('The updated verdict', boxbuildSectionReviewSchema),
      400: errorResponse(
        'Invalid ids, or open change requests remain (BOXBUILD_REVIEW_OPEN_CHANGE_REQUESTS)',
      ),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse('Project not shared with this vendor, or no such section'),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/sections/{sectionId}/reject`,
    tags: ['Box Build'],
    summary: 'Reject one requirement section (vendor)',
    description:
      'Marks the section `rejected` for this vendor and stores `note` as the reason. A rejection ' +
      'is terminal for the round rather than a to-do the customer can tick off, which is why the ' +
      'reason lives on the verdict instead of in the change request list. It still reopens the ' +
      'section for editing. Any other verdict clears the note, so a stale reason can never sit ' +
      'under a section that has since been approved.',
    security: [{ bearerAuth: [] }],
    request: { params: sectionParams, body: jsonBody(sectionReviewNoteSchema) },
    responses: {
      200: jsonResponse('The updated verdict', boxbuildSectionReviewSchema),
      400: errorResponse('Invalid ids, or an empty note'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse('Project not shared with this vendor, or no such section'),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/sections/{sectionId}/request-changes`,
    tags: ['Box Build'],
    summary: 'Ask the customer to change one requirement section (vendor)',
    description:
      'Records one change request against the section and moves this vendor’s verdict to ' +
      `\`changes_requested\`. Both in one transaction: a status with no note tells the customer ` +
      'to fix something without saying what, and a note with no status never reaches them. ' +
      `${REOPEN_NOTE} ${VERSION_NOTE} Call it again to add a second ask — the list is what the customer works ` +
      'through, and each entry is settled independently with the PATCH below.',
    security: [{ bearerAuth: [] }],
    request: { params: sectionParams, body: jsonBody(sectionReviewNoteSchema) },
    responses: {
      201: jsonResponse(
        'The verdict, including the new change request',
        boxbuildSectionReviewSchema,
      ),
      400: errorResponse('Invalid ids, or an empty note'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse('Project not shared with this vendor, or no such section'),
      409: errorResponse(
        'Requirements not submitted yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED), or too many ' +
          'change requests on this section (BOXBUILD_CHANGE_REQUEST_LIMIT)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/sections/{sectionId}/reset`,
    tags: ['Box Build'],
    summary: 'Undo this vendor’s verdict on one section (vendor)',
    description:
      'Puts the section back to `under_review` and clears any rejection note. The change ' +
      'requests are deliberately LEFT STANDING: undoing a verdict is not the same as dropping ' +
      'the asks, and a reviewer who wants those gone deletes them individually.',
    security: [{ bearerAuth: [] }],
    request: { params: sectionParams },
    responses: {
      200: jsonResponse('The updated verdict', boxbuildSectionReviewSchema),
      400: errorResponse('Invalid ids'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse('Project not shared with this vendor, or no such section'),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${VENDOR_BASE}/projects/{projectId}/sections/{sectionId}/change-requests/{requestId}`,
    tags: ['Box Build'],
    summary: 'Reword or settle one change request (vendor)',
    description:
      'Send `note` to reword the ask, `status` to settle it (`approved` once the customer’s edit ' +
      'satisfies it, `rejected` to drop it), or both. Neither is a 400 rather than a no-op — it ' +
      'is always a client bug, and a 200 would hide it. Only `open` requests block approving the ' +
      'section, so settling the last one here is what unblocks that.',
    security: [{ bearerAuth: [] }],
    request: {
      params: changeRequestParams,
      body: jsonBody(updateChangeRequestSchema),
    },
    responses: {
      200: jsonResponse('The updated change request', boxbuildChangeRequestSchema),
      400: errorResponse('Invalid ids, or neither `note` nor `status` sent'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse(
        'Project not shared, no such section, no verdict by this vendor yet, or no such request',
      ),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${VENDOR_BASE}/projects/{projectId}/sections/{sectionId}/change-requests/{requestId}`,
    tags: ['Box Build'],
    summary: 'Withdraw one change request (vendor)',
    description:
      'Removes the ask entirely. The section’s verdict is left where it is: whether removing the ' +
      'last ask means the section is now acceptable is the reviewer’s call, made with the ' +
      'approve path.',
    security: [{ bearerAuth: [] }],
    request: { params: changeRequestParams },
    responses: {
      204: { description: 'Withdrawn' },
      400: errorResponse('Invalid ids'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse(
        'Project not shared, no such section, no verdict by this vendor yet, or no such request',
      ),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/review/approve-all`,
    tags: ['Box Build'],
    summary: 'Approve every requirement section at once (vendor)',
    description:
      'Sets this vendor’s verdict to `approved` on every section the customer has saved, and ' +
      'returns the whole review as GET .../review would. Unlike the single-section approve this ' +
      'does NOT refuse on open change requests — it is the explicit "all of this is fine" ' +
      'gesture, and the asks it passes over stay in the list for the record. Each row is stamped ' +
      'with the version of this vendor’s spec it is being approved against.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams },
    responses: {
      200: jsonResponse('The whole review, after approving', boxbuildVendorReviewSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse('Project not shared with this vendor, or not a box build'),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/review/send-all-back`,
    tags: ['Box Build'],
    summary: 'Send every requirement section back for changes (vendor)',
    description:
      'Sets this vendor’s verdict to `changes_requested` on every saved section, reopening the ' +
      'whole form for the customer. Carries no note on purpose: it is the "this needs another ' +
      'pass" gesture, and one sentence attached to thirteen unrelated sections would say ' +
      'nothing useful under any of them. Per-section asks are what request-changes is for. ' +
      'Only THIS vendor is affected: the customer answers it with copies of its own.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams },
    responses: {
      200: jsonResponse(
        'The whole review, after sending it back',
        boxbuildVendorReviewSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse(
        'Not a vendor member of this org, or the share has been revoked',
      ),
      404: errorResponse('Project not shared with this vendor, or not a box build'),
      409: errorResponse(
        'The customer has not submitted these requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_BASE}/projects/{projectId}/reviews`,
    tags: ['Box Build'],
    summary: 'What every vendor says about this project’s requirements (customer)',
    description:
      'One entry per vendor holding this project’s RFQ — elecbits included — each carrying that ' +
      `vendor's verdict on every saved section, its change requests, and where it stands on the ` +
      `RFQ itself. ${MODEL_NOTE} That is why the customer's requirement editor is per vendor: ` +
      '"which sections must I fix" only has an answer once a vendor is named. The response ' +
      'carries the ORIGINAL spec once, in `sections`, and each vendor’s `spec` laid over it: ' +
      '`spec.data` is that vendor’s own copy when the customer has answered one of its change ' +
      'requests (`hasOwnCopy`), and null when the vendor simply reads the original — so the ' +
      'payload is never repeated per vendor. `review.sectionChangedSinceReview` is true when a ' +
      'vendor’s spec has moved since it gave its verdict. Each vendor’s `reopenedSections` are ' +
      'the ones it is asking about, and are answered with PATCH ' +
      `${CUSTOMER_BASE}/projects/{projectId}/sections/{section}/vendor-specs (or the per-board ` +
      'twin) naming that vendor; the top-level `reopenedSections` is the union across vendors, ' +
      'kept for existing clients.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Every vendor’s review', boxbuildProjectReviewsSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Box Build project not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
