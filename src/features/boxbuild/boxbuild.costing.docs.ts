import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  checkCostingSheetSchema,
  clientQuotePreviewQueryShape,
  clientQuotePreviewSchema,
  costingSheetListSchema,
  costingSheetSchema,
  createCostingSheetSchema,
  reopenCostingSheetSchema,
  runCostingChecksResponseSchema,
  sendClientQuoteResponseSchema,
  sendClientQuoteSchema,
  updateCostingSheetSchema,
} from './boxbuild.costing.schema.js';

const BASE = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/costing-sheets';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});
const sheetParams = projectParams.extend({ sheetId: z.string().uuid() });

const TAGS = ['Box Build'];
const SECURITY = [{ bearerAuth: [] }];

// The gate every costing route shares, documented once.
const gateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
  default: errorResponse('Unexpected error'),
};
const NOT_SUBMITTED =
  'The customer has not submitted the requirements yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED)';
const PROJECT_404 = 'Project not shared with this vendor, or not a box build project';
const SHEET_404 = `${PROJECT_404}, or no such sheet of this org on it (BOXBUILD_COSTING_NOT_FOUND)`;

/**
 * Swagger for box build costing sheets — the vendor's per-SKU quote workbooks, their check, and
 * "Send to client". Kept apart from boxbuild.quotes.docs.ts: the sheets are the vendor's internal
 * working, and the quote offer they write is documented there.
 */
export const registerBoxBuildCostingDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: BASE,
    tags: TAGS,
    summary: "List the vendor org's costing sheets on a box build project",
    description:
      'Every costing sheet this vendor org has on the project, oldest first, without the ' +
      'workbook: each carries `summary` (unit price, total cost, contract value and NRE in USD, ' +
      'volume, FX rate, BOM line count) instead of `data` and `result`. `clientQuote` says what ' +
      'the customer currently has: the forwarded offer, which sheets (at which revisions) it was ' +
      'written from, and `isStale` when a sheet in it has been reopened since, or a sheet still ' +
      'marked sent is no longer in the forwarded quote.',
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('Sheets and the client quote state', costingSheetListSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse(PROJECT_404),
      409: errorResponse(NOT_SUBMITTED),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: BASE,
    tags: TAGS,
    summary: 'Create a costing sheet (from the template, a workbook, or a copy)',
    description:
      'Starts a sheet in `calculation`, revision 1. With `data` it holds that workbook; with ' +
      "`copyFromSheetId` a copy of another of this org's sheets on the project (any stage); with " +
      "neither, the base template: the template's inputs, rate card and PCB calculator, one " +
      'bare-PCB line, and no stations, NRE, cost-down or open items. Never both. The server ' +
      'calculates `result` with the costing engine; a client never sends one. At most 50 sheets ' +
      'per vendor per project. The body limit on create and save is `COSTING_BODY_LIMIT` (2 MB ' +
      'by default), not the global one, and a body is read only once the caller is ' +
      'authenticated, holds the permission and has the project shared with its org; it may ' +
      'hold at most 40,000 JSON values. Each list is counted before its rows are read.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(createCostingSheetSchema) },
    responses: {
      201: jsonResponse('The new sheet with its calculated result', costingSheetSchema),
      400: errorResponse(
        'Invalid project id, or the body failed validation: `details.issues` lists up to 50 problems as { path, message } and `details.total` counts them all',
      ),
      404: errorResponse(
        `${PROJECT_404}, or copyFromSheetId is not a sheet of this org here`,
      ),
      409: errorResponse(
        `${NOT_SUBMITTED}, or the sheet limit is reached (BOXBUILD_COSTING_LIMIT)`,
      ),
      413: errorResponse(
        'The body is larger than COSTING_BODY_LIMIT, or holds more than 40,000 JSON values or nests deeper than 12 levels (BODY_TOO_COMPLEX)',
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/client-quote/preview`,
    tags: TAGS,
    summary: 'Preview what the customer would be shown for these sheets',
    description:
      'The per-SKU figures a send would store — unit price, the eight category prices, contract ' +
      'value, NRE — in the chosen currency, by the same rule a send writes the offer lines with ' +
      "(per category: round(cost × factor × 100) minor units, then the quote lines' markup " +
      "round(profitPct × 10000) bps, half-up on the unit; INR uses each sheet's own fxInrPerUsd). " +
      '`subtotal` is what the offer subtotal would be. `openItems` lists the open items a send ' +
      'would include with includeOpenItems: duplicates across SKUs folded, and items typed ' +
      '"Internal" left out — those never reach the customer. `notCheckedSheetIds`, ' +
      '`outOfScopeLineKinds` and `handPricedLineKinds` are what would stop a send; the last ' +
      "names categories every sheet prices at 0 while the caller's own offer (the one their send " +
      'would write) holds a price typed by hand. Stores nothing.',
    security: SECURITY,
    request: { params: projectParams, query: clientQuotePreviewQueryShape },
    responses: {
      200: jsonResponse('The customer preview', clientQuotePreviewSchema),
      400: errorResponse(
        'Invalid project id, sheetIds missing or not ids, or a sheet priced larger than a quote can hold (BOXBUILD_QUOTE_AMOUNT_TOO_LARGE)',
      ),
      404: errorResponse(`${SHEET_404}; details.sheetIds names the missing ones`),
      409: errorResponse(NOT_SUBMITTED),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/client-quote/send`,
    tags: TAGS,
    summary: "Send checked sheets to the customer as the org's box build quote (owner)",
    description:
      "One transaction, through the existing quote paths: the org's forward is withdrawn; the " +
      "sender's offer is created (or its note and currency updated); every category the project " +
      'buys is saved with one sub-line per sheet that has a price there (label "<skuCode> - ' +
      '<title>", quantity = volume, unit "Pieces", sourcedUnitCost and marginBps by the ' +
      'customer-money rule, description "From costing sheet rev N"), or with no working when no ' +
      "sheet has one, keeping the category's note; the client terms are stored on the offer; " +
      'and the offer is forwarded. A category every sheet prices at 0 over a price typed by hand ' +
      'on the offer is refused rather than zeroed (once a send has written the offer and it was ' +
      "not hand-edited since, its lines are the send's own and may be zeroed). The " +
      'sheets become `sent` (sentRevision = revision); a sheet that was `sent` and is left out of ' +
      'this send drops back to `checked`. The offer subtotal equals the sum of the SKU contract ' +
      'values exactly; NRE is shown in the terms and is not an offer line. The offer keeps its ' +
      'tax rate (0 for a new offer).',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(sendClientQuoteSchema) },
    responses: {
      200: jsonResponse(
        'The offer written and forwarded, and the sheets',
        sendClientQuoteResponseSchema,
      ),
      400: errorResponse(
        'Invalid project id, the body failed validation, a figure too large for a quote (BOXBUILD_QUOTE_AMOUNT_TOO_LARGE), or a line the quote API would refuse (BOXBUILD_COSTING_LINE_INVALID)',
      ),
      403: errorResponse(
        'Not an owner of this vendor org (forwarding is owner-only), or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(`${SHEET_404}; details.sheetIds names the missing ones`),
      409: errorResponse(
        `${NOT_SUBMITTED}; a sheet is not checked (BOXBUILD_COSTING_NOT_CHECKED, details.sheetIds); a category with a price is outside the project's scope (BOXBUILD_COSTING_SCOPE_MISMATCH, details.lineKinds); the customer has accepted the org's quote (BOXBUILD_QUOTE_ACCEPTED_LOCKED); a requirement section is not approved (REQUIREMENTS_NOT_APPROVED, details.unapproved); the sheets would zero a hand-priced category (BOXBUILD_COSTING_HAND_LINES, details.lineKinds); or the offer holds lines the sheets do not price (BOXBUILD_COSTING_OFFER_MISMATCH)`,
      ),
      401: gateErrors[401],
      default: gateErrors.default,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${BASE}/{sheetId}`,
    tags: TAGS,
    summary: 'Get one costing sheet whole',
    description:
      'The workbook (`data`), the server-calculated `result` at the last save, the last check ' +
      'run, and the stage. `updatedAt` and `revision` are what a save must send back.',
    security: SECURITY,
    request: { params: sheetParams },
    responses: {
      200: jsonResponse('The sheet', costingSheetSchema),
      400: errorResponse('Invalid project or sheet id'),
      404: errorResponse(SHEET_404),
      409: errorResponse(NOT_SUBMITTED),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${BASE}/{sheetId}`,
    tags: TAGS,
    summary: 'Save a costing sheet whole (calculation only)',
    description:
      "Replaces the workbook and stores the engine's calculation of it. Only in `calculation`. " +
      'Optimistic concurrency: `expectedRevision` and `expectedUpdatedAt` must be the ones last ' +
      'read, or the save is refused with the current pair in `details` rather than overwriting ' +
      'another edit. The revision does not change on a save (it counts reopenings).',
    security: SECURITY,
    request: { params: sheetParams, body: jsonBody(updateCostingSheetSchema) },
    responses: {
      200: jsonResponse(
        'The saved sheet with its new result and updatedAt',
        costingSheetSchema,
      ),
      400: errorResponse(
        'Invalid id, or the body failed validation: `details.issues` lists up to 50 problems as { path, message } and `details.total` counts them all',
      ),
      404: errorResponse(SHEET_404),
      409: errorResponse(
        `${NOT_SUBMITTED}; the sheet is not in calculation (BOXBUILD_COSTING_LOCKED, details.stage); or it changed since it was read (BOXBUILD_COSTING_STALE, details.revision and details.updatedAt)`,
      ),
      413: errorResponse(
        'The body is larger than COSTING_BODY_LIMIT, or holds more than 40,000 JSON values or nests deeper than 12 levels (BODY_TOO_COMPLEX)',
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/{sheetId}/submit`,
    tags: TAGS,
    summary: 'Submit a costing sheet for checking',
    description:
      '`calculation` -> `checking`; the sheet is read-only from here. The submitter becomes the ' +
      'preparer of the revision. No body.',
    security: SECURITY,
    request: { params: sheetParams },
    responses: {
      200: jsonResponse('The sheet in checking', costingSheetSchema),
      400: errorResponse('Invalid project or sheet id'),
      404: errorResponse(SHEET_404),
      409: errorResponse(
        `${NOT_SUBMITTED}, or the sheet is not in calculation (BOXBUILD_COSTING_STAGE_INVALID, details.stage and details.allowedFrom)`,
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/{sheetId}/run-checks`,
    tags: TAGS,
    summary: 'Run the automatic checks on a costing sheet (stores nothing)',
    description:
      'Every automatic check as it stands now, in a fixed order: recompute, pricesPresent, ' +
      'firmness, barePcb, fxRate (against the platform USD→INR rate), volume, attrition, ' +
      'rateCard, conversion, margin, nre, openItems, categoryTieOut. `fail` blocks an approval; ' +
      '`warn` is for the checker to read. Any stage. No body.',
    security: SECURITY,
    request: { params: sheetParams },
    responses: {
      200: jsonResponse('The automatic checks', runCostingChecksResponseSchema),
      400: errorResponse('Invalid project or sheet id'),
      404: errorResponse(SHEET_404),
      409: errorResponse(NOT_SUBMITTED),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/{sheetId}/check`,
    tags: TAGS,
    summary: 'Approve a costing sheet or send it back',
    description:
      'Only in `checking`. The server re-runs the automatic checks now and stores them with the ' +
      "checklist and verdict as the sheet's `check`. `approved` -> `checked`, refused while any " +
      'automatic check fails or any of the eight manual checks is unticked (a key left out counts ' +
      'as unticked). `sentBack` -> `calculation` and needs a note. Anyone with quote rights may ' +
      'check, the preparer included.',
    security: SECURITY,
    request: { params: sheetParams, body: jsonBody(checkCostingSheetSchema) },
    responses: {
      200: jsonResponse('The sheet after the decision', costingSheetSchema),
      400: errorResponse(
        'Invalid id, the body failed validation, or a send-back without a note',
      ),
      404: errorResponse(SHEET_404),
      409: errorResponse(
        `${NOT_SUBMITTED}; the sheet is not in checking (BOXBUILD_COSTING_STAGE_INVALID); or an approval with a failing check or an unticked item (BOXBUILD_COSTING_CHECK_FAILED, details.failedAutoChecks and details.uncheckedManualChecks)`,
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${BASE}/{sheetId}/reopen`,
    tags: TAGS,
    summary: 'Reopen a costing sheet for changes (new revision)',
    description:
      '`checking`, `checked` or `sent` -> `calculation`, revision + 1. Reopening a sent sheet ' +
      'does not withdraw the quote the customer has; the list reports it stale until the sheet ' +
      'is checked and sent again.',
    security: SECURITY,
    request: { params: sheetParams, body: jsonBody(reopenCostingSheetSchema) },
    responses: {
      200: jsonResponse('The sheet in calculation', costingSheetSchema),
      400: errorResponse('Invalid id, or the body failed validation'),
      404: errorResponse(SHEET_404),
      409: errorResponse(
        `${NOT_SUBMITTED}, or the sheet is already in calculation (BOXBUILD_COSTING_STAGE_INVALID)`,
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: `${BASE}/{sheetId}`,
    tags: TAGS,
    summary: 'Delete a costing sheet (calculation and never sent)',
    description:
      'A sheet that has ever been sent is kept as the record of what the customer was quoted.',
    security: SECURITY,
    request: { params: sheetParams },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid project or sheet id'),
      404: errorResponse(SHEET_404),
      409: errorResponse(
        `${NOT_SUBMITTED}, or the sheet is not in calculation or has been sent (BOXBUILD_COSTING_LOCKED)`,
      ),
      ...gateErrors,
    },
  });
};
