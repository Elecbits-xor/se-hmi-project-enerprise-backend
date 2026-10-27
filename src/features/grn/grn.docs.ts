import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { filedReportDownloadSchema } from '../../shared/pdf/report.schema.js';
import { z } from '../../shared/zod.js';
import {
  addGrnLineSchema,
  cancelGrnSchema,
  createGrnSchema,
  grnLineSchema,
  grnListSchema,
  grnLabelsQuerySchema,
  grnSchema,
  issueGrnSchema,
  listGrnsQuerySchema,
  updateGrnLineSchema,
} from './grn.schema.js';

const inwardParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const grnParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const grnLineParam = z.object({
  orgId: z.string().uuid(),
  id: z.string().uuid(),
  lineId: z.string().uuid(),
});

/** The errors every one of these routes can return, so each entry lists only its own. */
const commonErrors = {
  401: errorResponse('Not authenticated'),
  403: errorResponse('Not a member of the organization'),
  default: errorResponse('Unexpected error'),
};

/**
 * OpenAPI registration for GRNs.
 *
 * Includes the nested `POST /inwards/{id}/grns`, even though that path is mounted on the inward
 * router: the document it creates is described here, so its request and response schemas stay beside
 * the rest of the document's paths rather than being documented from the other feature.
 */
export const registerGrnDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/inwards/{id}/grns',
    tags: ['GRN'],
    summary: 'Create and issue a GRN against a receipt line',
    description:
      'One `lines[]` entry per PHYSICAL PACKAGE. A receipt line of 500 that arrived as two reels ' +
      'of 250 is two entries naming the same `inwardLineId` with different `lotNumber` values, ' +
      'because a printed label names exactly one package and the two can be judged ' +
      'separately.\n\n' +
      'The same package may not be counted twice: a (`inwardLineId`, `lotNumber`) pair already on ' +
      'a live GRN is refused with 409 `GRN_LINES_ALREADY_RECEIVED`, and repeating the pair within ' +
      'one payload is a 400. Cartons with NO lot number are exempt from both \u2014 there is ' +
      'nothing to compare them on.\n\n' +
      "The document gets a number from the org's counter. Package numbers come from array order. " +
      'The whole thing is one transaction with the receipt locked.\n\n' +
      'It is then ISSUED in the same request: IQC tasks are opened for its cartons and they are ' +
      'received into stock at `quarantine`, so a line goes to inspection as soon as it is ' +
      'counted, whatever the rest of the delivery is doing. `notStockedLineNos` names any carton ' +
      'whose stock did not post.\n\n' +
      'The exception is `discrepancies`: the mismatches the clerk flagged on these cartons. They ' +
      'are filed against the line in the same transaction, and the GRN stays a `draft`, out of ' +
      'inspection, until they are resolved. Resolving the last note that holds it issues it.\n\n' +
      'A GRN documents ONE receipt line: cartons spanning two lines answer 400, so cut a ' +
      'document per line. ONE OPEN document per LINE: while that line has a `draft` a second ' +
      'attempt answers 409 naming it, because the carton belongs on that document rather than a ' +
      'rival one. Another line\u2019s draft does NOT block this one, and an ISSUED GRN does not ' +
      'block a new one \u2014 it takes no further cartons, so a line left short must be able to ' +
      'open a second document. A carton naming a line that is not on this receipt answers 400 ' +
      'listing the ids.\n\n' +
      'An unresolved discrepancy on THIS line, or one raised against the whole delivery, answers ' +
      '409 `UNRESOLVED_DISCREPANCIES` listing the notes. A note on another line does not block ' +
      'this one.\n\n' +
      'Creating one advances the receipt: off the gate as soon as anything is counted, and to ' +
      '`completed` once every line is on a document with no note outstanding.\n\n' +
      "The cartons define the count, so each receipt line's `receivedQty` is recomputed from them. " +
      'Nothing is checked against `expectedQty` — a delivery may be short or over, and that ' +
      'variance is what the document exists to record.\n\n' +
      '`acceptedQty` and `rejectedQty` are required on every carton and must add up to its ' +
      '`receivedQty` exactly: every piece that arrived is either usable or turned away at the ' +
      'dock. Recording them does NOT skip inspection ' +
      '— issuing still generates IQC tasks, and IQC writes the final numbers over these. ' +
      '`expiryDate` must be after `manufacturingDate` when both are given.',
    security: [{ bearerAuth: [] }],
    request: { params: inwardParam, body: jsonBody(createGrnSchema) },
    responses: {
      201: jsonResponse('The GRN', grnSchema),
      400: errorResponse(
        'Validation error, or a package naming a line of another receipt',
      ),
      404: errorResponse('Inward not found'),
      409: errorResponse('An uncounted line, over-labelling, or a cancelled receipt'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/grns',
    tags: ['GRN'],
    summary: "List the org's GRNs",
    description:
      'One page, newest first. `q` matches the GRN number; `inwardId` narrows to one receipt, ' +
      'which is the reconciliation read and the reason a receipt may have several. Each row ' +
      'carries `lineCount` and `receivedQtyTotal` computed in SQL rather than the packages ' +
      'themselves.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      query: listGrnsQuerySchema,
    },
    responses: {
      200: jsonResponse('One page of GRNs', grnListSchema),
      400: errorResponse('Invalid query'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/grns/{id}',
    tags: ['GRN'],
    summary: 'One GRN with every package',
    description:
      'Each package carries the part identity read through its receipt line rather than a copy, ' +
      'so the two cannot disagree. `acceptedQty` and `rejectedQty` are always set on a carton ' +
      'created now; they can be null only on a carton written before the split became required.',
    security: [{ bearerAuth: [] }],
    request: { params: grnParam },
    responses: {
      200: jsonResponse('The GRN', grnSchema),
      400: errorResponse('Invalid id'),
      404: errorResponse('GRN not found'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/grns/{id}/labels',
    tags: ['GRN'],
    summary: 'Receiving labels as a PDF',
    description:
      'Renders the goods-receiving labels on the server and returns a short-lived download link. ' +
      'One page per carton, each the size of the sticker (`widthIn` × `heightIn`, inches). ' +
      '`scope=line` prints the carton `lineId`; `scope=part` prints every carton of that part on ' +
      'this GRN (one per lot). Each label carries a Code 128 of the GRN number and a PDF417 of the ' +
      'GS1 tracking string. The PDF is stored and only rendered again when the labels change. ' +
      '409 `GRN_CANCELLED` for a cancelled GRN; 404 `GRN_LINE_NOT_FOUND` for a line not on it; ' +
      '503 `PDF_RENDERER_UNAVAILABLE` where PDF rendering is not configured.',
    security: [{ bearerAuth: [] }],
    request: { params: grnParam, query: grnLabelsQuerySchema },
    responses: {
      200: jsonResponse('A link to the labels PDF', filedReportDownloadSchema),
      400: errorResponse('Invalid id or query'),
      404: errorResponse('GRN or GRN line not found'),
      409: errorResponse('GRN_CANCELLED'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/grns/{id}/issue',
    tags: ['GRN'],
    summary: 'Issue a GRN',
    description:
      'Issues a draft by hand. GRNs issue themselves on create, or when the notes holding them ' +
      'are resolved, so this is the fallback for a draft nothing issued. An open discrepancy on ' +
      'its line, or on the whole delivery, answers 409 `UNRESOLVED_DISCREPANCIES`.\n\n' +
      "Moves `draft` to `issued`. The status is part of the update's WHERE, so the transition is " +
      'atomic and two callers cannot both succeed. After issue a correction is a new document or ' +
      'a cancellation, never an edit. Any other state answers 409.',
    security: [{ bearerAuth: [] }],
    request: { params: grnParam, body: jsonBody(issueGrnSchema) },
    responses: {
      200: jsonResponse('The GRN', grnSchema),
      404: errorResponse('GRN not found'),
      409: errorResponse('The GRN is not a draft'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/grns/{id}/cancel',
    tags: ['GRN'],
    summary: 'Void a GRN',
    description:
      'Sets the document to `cancelled` and reverses whatever it credited to stock. Works from ' +
      '`draft` (nothing to reverse) and from `issued`.\n\n' +
      'The reversal is read from the events the issue wrote, not recomputed from the cartons, so it ' +
      'can only undo what was actually credited. The cartons remain on the record but stop counting, ' +
      'so every receipt line they touched has its received total recomputed — which is also what ' +
      'frees the receipt for a new document.\n\n' +
      'Its IQC tasks that nobody has started are removed (and audited). Once any of its inspections ' +
      'has started the cancel is refused with `GRN_ALREADY_INSPECTED`: correct that lot through an ' +
      'NCR or a stock adjustment instead. Material already released or issued also refuses ' +
      '(`STOCK_INSUFFICIENT`), because goods that were used cannot be un-received.\n\n' +
      '`reason` is required: a cancellation without one says something was undone and nothing about ' +
      'why.',
    security: [{ bearerAuth: [] }],
    request: { params: grnParam, body: jsonBody(cancelGrnSchema) },
    responses: {
      200: jsonResponse('The cancelled GRN', grnSchema),
      400: errorResponse('Missing reason'),
      404: errorResponse('GRN not found'),
      409: errorResponse(
        'Already cancelled, already being inspected, or its stock was already moved on',
      ),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/grns/{id}/lines',
    tags: ['GRN'],
    summary: 'Add a carton to a draft',
    description:
      'For a carton found when the box came apart. `lineNo` is assigned from the end of the ' +
      "document's series, and the receipt line's received total is recomputed to include it.\n\n" +
      'Draft only — 409 once issued.',
    security: [{ bearerAuth: [] }],
    request: { params: grnParam, body: jsonBody(addGrnLineSchema) },
    responses: {
      201: jsonResponse('The carton', grnLineSchema),
      400: errorResponse("Validation error, or a line that is not on this GRN's inward"),
      404: errorResponse('GRN not found'),
      409: errorResponse('The GRN is not a draft'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/grns/{id}/lines/{lineId}',
    tags: ['GRN'],
    summary: 'Edit a carton of a draft',
    description:
      'Everything a person learns by opening the carton: the lot printed inside, the real count, and ' +
      'how much of it is usable. Any subset, at least one field.\n\n' +
      '`receivedQty` is editable because the figure recorded at receipt is a reading off a label and ' +
      'opening the carton establishes the truth — which may be more or less. Changing it recomputes ' +
      "the receipt line's total, so the two cannot disagree.\n\n" +
      'When any of `receivedQty`, `acceptedQty` or `rejectedQty` is sent, accepted plus rejected ' +
      'must equal received after the edit (400 `GRN_SPLIT_MISMATCH`), and a carton with no split ' +
      'yet must be given both (400 `GRN_SPLIT_REQUIRED`). The split cannot be cleared.\n\n' +
      'Draft only — 409 once issued, when the labels are out and the stock has moved.',
    security: [{ bearerAuth: [] }],
    request: { params: grnLineParam, body: jsonBody(updateGrnLineSchema) },
    responses: {
      200: jsonResponse('The carton', grnLineSchema),
      400: errorResponse('Empty body, or a verdict exceeding what the carton holds'),
      404: errorResponse('GRN or carton not found'),
      409: errorResponse('The GRN is not a draft'),
      ...commonErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/customer/orgs/{orgId}/grns/{id}/lines/{lineId}',
    tags: ['GRN'],
    summary: 'Remove a carton from a draft',
    description:
      'Its number is not reused, so a gap appears — renumbering would change what "carton 3" ' +
      "refers to on anything already written down. The receipt line's received total is recomputed. " +
      'Draft only.',
    security: [{ bearerAuth: [] }],
    request: { params: grnLineParam },
    responses: {
      204: { description: 'Removed' },
      404: errorResponse('GRN or carton not found'),
      409: errorResponse('The GRN is not a draft'),
      ...commonErrors,
    },
  });
};
