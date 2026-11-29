import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  clientQuoteFeedbackResponseSchema,
  clientQuoteImportSchema,
  clientQuoteRevisionSchema,
  customerClientQuoteListSchema,
  customerClientQuoteRevisionSchema,
  saveClientQuoteFeedbackSchema,
  saveClientQuoteSchema,
  vendorClientQuoteResponseSchema,
  vendorClientQuoteSchema,
} from './boxbuild.clientQuote.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild/projects/{projectId}/client-quote';
const CUSTOMER_PATH =
  '/customer/orgs/{orgId}/boxbuild/projects/{projectId}/client-quotes';

const projectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

const quoteParams = projectParams.extend({ quoteId: z.string().uuid() });

const revisionParams = quoteParams.extend({
  revisionNo: z
    .string()
    .regex(/^[1-9][0-9]{0,8}$/)
    .openapi({ description: 'The revision number as the customer counts it, from 1' }),
});

// The import's multipart body: the workbook and nothing else.
const workbookForm = z.object({
  file: z.string().openapi({
    format: 'binary',
    description: 'The costing workbook: one .xlsx file of at most 5 MB.',
  }),
});

const TAGS = ['Box Build'];
const SECURITY = [{ bearerAuth: [] }];

// The gate every vendor client quote route shares, documented once.
const gateErrors = {
  401: errorResponse('Missing, invalid, or expired token'),
  403: errorResponse(
    'Not a vendor member of this org, lacking the permission, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
  default: errorResponse('Unexpected error'),
};
// Publish and withdraw put prices in front of the customer: owner-only, as forwarding a quote is.
const ownerGateErrors = {
  ...gateErrors,
  403: errorResponse(
    'Not an owner of this vendor org (publishing is owner-only, as forwarding a quote is), or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
  ),
};
// Taking the quote back stays open once the relationship has ended, so no RFQ_ACCESS_REVOKED.
const RETRACT_NOTE =
  'Allowed after the customer relationship has ended: a vendor can always take its own quote ' +
  'back from the customer, as long as the project was shared with it.';
const PROJECT_404 = 'Project not shared with this vendor, or not a box build project';
const QUOTE_404 = `${PROJECT_404}, or this org has no client quote on it (BOXBUILD_CLIENT_QUOTE_NOT_FOUND)`;
const STALE_409 =
  'The quote has been saved since `expectedRevision` (BOXBUILD_CLIENT_QUOTE_STALE, details.revision)';

/**
 * Swagger for box build client quotes — the quote table a vendor imports from its costing
 * workbook (working copy, import, approve, publish, withdraw) and the customer's read of the
 * published copies. Kept apart from the costing docs, whose "client quote" preview and send build
 * a quote offer from the costing sheets; this one is the workbook's own table.
 */
export const registerBoxBuildClientQuoteDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: "Get the vendor org's client quote on a box build project",
    description:
      "The org's one client quote on the project: its working copy whole (`data`, a " +
      '`ClientQuoteDocument`), its `stage` (`draft` or `approved`), the revision approve, ' +
      'publish and the next save send back as `expectedRevision`, the approval ' +
      '(`approvedRevision`, `approvedAt`, `approvedBy`), and where the published copy stands — ' +
      '`publishedRevision`, `publishedRevisionNo` (the same publication as the customer counts ' +
      'it: 1 for the first publish, one up for every publish of a new revision), `publishedAt`, ' +
      '`publishedBy`, and `hasUnpublishedChanges` (true when a copy is published and the quote ' +
      "was saved since). `customerFeedback` is the customer's feedback on the published copy, a " +
      'remark per row by its key, with the published `revision` it was written against, its ' +
      '`version`, when and by whom; null until the customer first saves some, kept through a ' +
      'withdraw and a re-dated publish, and null again once a new revision is published (the ' +
      'customer reads the earlier feedback with its revision). `data` is a document of either ' +
      'version (`AnyClientQuoteDocument`). `quote` is ' +
      'null while the org has none. Gated by the RFQ share, as the quote routes are; the ' +
      "requirements need not be submitted. Only the caller org's own quote is returned.",
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse(
        "The org's client quote, or null",
        vendorClientQuoteResponseSchema,
      ),
      400: errorResponse('Invalid project id'),
      404: errorResponse(PROJECT_404),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'put',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: 'Save the client quote working copy whole (create or replace), as a draft',
    description:
      'Stores `data` as the working copy: the first save creates the quote at revision 1 (201), ' +
      'every later one replaces it as revision + 1 (200). A quote created after the org deleted ' +
      'its last one continues from the revision that one reached, so a revision number never ' +
      'names two different tables. Either way the quote is a `draft`, and ' +
      'a replace clears its approval. With `expectedRevision`, the save only applies over that ' +
      'revision: otherwise it is refused (409 BOXBUILD_CLIENT_QUOTE_STALE) with the stored ' +
      'revision in `details.revision` (null when the quote is gone); without it the save ' +
      'replaces whatever is stored. The published copy is never touched — the customer keeps it ' +
      'until the next publish. `data` is either version, chosen by `schemaVersion`. Version 1 ' +
      '(`ClientQuoteDocument`, what the import produces) is strict and bounded: 1-16 `columns` with unique ' +
      '`key`s ([a-z0-9-], ≤ 60), labels ≤ 120; 1-60 `rows` with unique keys, labels ≤ 200, ' +
      'remarks ≤ 500, and exactly one value per column (a number between -1e12 and 1e12, or ' +
      'null for an empty cell); ≤ 40 `nre` items (amount ≥ 0 or null, note ≤ 500, an optional ' +
      "`kind` of `item` or `total` — the sheet's own total row — and optional `values`, one " +
      'figure ≥ 0 or null per NRE column, whose first must equal `amount`); optional ' +
      '`nreColumns`, 1-4 headings of ≤ 40 characters (absent is one INR column), and ' +
      '`nreNote` ≤ 200 (shown beside the NRE heading); ≤ 20 `notes` of ≤ 1000 characters. A ' +
      'document saved before the NRE columns existed, without these fields, is still valid. ' +
      'Version 2 (`ClientQuoteDocumentV2`) prices several options: `currency`, `unitNote`, `fx` ' +
      '(`{ usdInr > 0 }` or null), 1-4 `tables` with unique `key`s, document-wide `notes` and ' +
      '`source`. Each table has a `title` (≤ 200), a `unitNote` override or null, and the v1 ' +
      "table's rules for its `columns` and `rows` (1-16 and 1-60); row keys are unique across " +
      'the whole document. Each table also has `nreColumns` (≤ 4, at least one while it has NRE ' +
      'items), `nreNote` or null, ≤ 20 `notes`, and ≤ 40 `nre` items of `kind` `item`, `total` ' +
      'or `group`. Every item with `values` holds one per NRE column, and its `amount` is ' +
      'values[0]. A `group` is a heading whose amount and values are null; `level: 1` marks a ' +
      "group's sub-item and must follow a group or another level-1 item. " +
      'Strings are trimmed and may not contain U+0000 or an unpaired surrogate. Every list is ' +
      'counted before its items are read. The body is read with the global JSON limit.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(saveClientQuoteSchema) },
    responses: {
      200: jsonResponse(
        'The working copy replaced, as a new draft revision',
        vendorClientQuoteSchema,
      ),
      201: jsonResponse('The quote created at revision 1', vendorClientQuoteSchema),
      400: errorResponse(
        'Invalid project id, malformed JSON, or the body failed validation (a row whose values do not match the columns, an NRE item whose `values` do not match `nreColumns` or whose `amount` is not its first value, a repeated key, an unknown `schemaVersion`, …): `details.issues` lists up to 50 problems as { path, message } (paths like `data.rows.3.values` or `data.tables.1.nre.2.level`) and `details.total` counts them all',
      ),
      404: errorResponse(PROJECT_404),
      409: errorResponse(
        'The quote moved on since `expectedRevision` was read, or is gone (BOXBUILD_CLIENT_QUOTE_STALE, details.revision)',
      ),
      413: errorResponse('The body is larger than the global JSON limit (BODY_LIMIT)'),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: VENDOR_BASE,
    tags: TAGS,
    summary: "Delete the vendor org's client quote (never while published)",
    description:
      'Removes the quote and its working copy. Refused while a copy is published to the ' +
      `customer: withdraw it first. The history of the quote is kept. ${RETRACT_NOTE}`,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      204: { description: 'Deleted' },
      400: errorResponse('Invalid project id'),
      404: errorResponse(QUOTE_404),
      409: errorResponse(
        'A copy is published to the customer (BOXBUILD_CLIENT_QUOTE_PUBLISHED, details.publishedRevision)',
      ),
      ...gateErrors,
      403: errorResponse('Not a vendor member of this org, or lacking the permission'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/import`,
    tags: TAGS,
    summary: "Read a costing workbook's quote table into a client quote document",
    description:
      'Parses only: nothing is stored. Returns the `ClientQuoteDocument` read from the workbook ' +
      'for the vendor to review, and `warnings` worth a look that did not stop the import (a ' +
      "subtotal or total — the table's or the NRE block's own — that does not equal the rows " +
      'above it, within 0.01; a column with no figure in any row). Save it with PUT. The table ' +
      'is read from the sheet named "For Customer" (else the first sheet holding a header ' +
      'cell): the header cell reads "Cost element" or "Cost Heads" (or "Cost Head", in any ' +
      'case), the columns are the headers to its right up to a blank or a "Remarks" column, ' +
      'the rows run down from the header while their label is not blank (a label starting ' +
      '"Total" or holding the words "cost per unit" is a total), and the NRE items follow the ' +
      'first "NRE" / "One time NRE" label below the table. The cells right of that label head ' +
      'the NRE columns (`nreColumns`, at most 4) where an item below has a value; the lines in ' +
      'the label column between the table and that label ("All NRE is as per actuals"), then ' +
      'the cells right of it over no value ("1USD", 96, "INR" reads "1 USD = 96 INR"), make ' +
      '`nreNote`, joined with " · " (at most 200 characters, else 422). With no such heading ' +
      'cells, the amounts are read from the cell right of the label as one INR column. An NRE ' +
      'item starting "Total" is the sheet\'s own total row (`kind: total`), and one priced in ' +
      'text keeps the text as its `note` ("Not Included", "TBD"). Cells are ' +
      "read as the workbook last calculated them (a formula's cached result); nothing is " +
      'evaluated and no external link is followed. The workbook is read only once the caller ' +
      'is authenticated, holds the permission and has the project shared with its org. It is ' +
      'parsed on a thread of its own with a memory cap and a 20 s deadline, one at a time per ' +
      'server: a workbook that outruns either is refused (422), and an import that arrives while ' +
      'another is running is refused at once (429) and may be retried. Worksheet parts the table ' +
      'does not use (data validations, column definitions, tables, drawings) are not read at all.',
    security: SECURITY,
    request: {
      params: projectParams,
      body: {
        required: true,
        content: { 'multipart/form-data': { schema: workbookForm } },
      },
    },
    responses: {
      200: jsonResponse('The parsed document and its warnings', clientQuoteImportSchema),
      400: errorResponse(
        'Invalid project id, no `file` part, a file that is not .xlsx, more than one file, or any other form field',
      ),
      404: errorResponse(PROJECT_404),
      413: errorResponse('The file is larger than 5 MB'),
      422: errorResponse(
        'The workbook could not be imported (BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED): not an .xlsx (a password-protected or .xls file), damaged, unpacking past 32 MB, too large or complex (more than 1,500,000 cells, 2,000 merged ranges on a sheet or 10,000 in all, 250,000 merged cells or 1,000,000 named-range cells, a reference past Excel\'s last row or column, or a parse past the memory cap or the 20 s deadline), no quote table (no "For Customer" sheet and no "Cost element" or "Cost Heads" header, or a "For Customer" sheet without one), more than 16 columns, 60 rows, 40 NRE items or 4 NRE columns, an NRE note past 200 characters, or a cell breaking a bound the save enforces; the message says which',
      ),
      429: errorResponse(
        'Another workbook is being imported on this server (BOXBUILD_CLIENT_QUOTE_IMPORT_BUSY); retry in a moment',
      ),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/approve`,
    tags: TAGS,
    summary: 'Approve the client quote at the revision reviewed',
    description:
      'Marks the working copy `approved` at its current revision, which `expectedRevision` must ' +
      'name: a quote saved since is refused (409 BOXBUILD_CLIENT_QUOTE_STALE) rather than ' +
      'approving a revision nobody reviewed. Approving an approved revision again re-stamps ' +
      '`approvedAt` and `approvedBy`. The next save drops the quote back to `draft`.',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(clientQuoteRevisionSchema) },
    responses: {
      200: jsonResponse(
        'The quote, approved at its current revision',
        vendorClientQuoteSchema,
      ),
      400: errorResponse('Invalid project id, or the body failed validation'),
      404: errorResponse(QUOTE_404),
      409: errorResponse(STALE_409),
      ...gateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/publish`,
    tags: TAGS,
    summary: 'Publish the approved client quote to the customer (owner)',
    description:
      'Copies the working copy as it stands — document, title and revision — to the published ' +
      'copy the customer reads, replacing any earlier publish; `publishedAt` is now. Publishing ' +
      'the revision already published re-dates it, and its numbered publication with it. Any ' +
      'other revision is recorded as the next publication (`publishedRevisionNo` + 1, 1 for the ' +
      "first) and supersedes the one before; the customer's feedback moves onto the publication " +
      'it was written on, where the customer still reads it, and the new revision starts with ' +
      'none (`customerFeedback` null). `expectedRevision` names the revision the ' +
      'owner reviewed (409 BOXBUILD_CLIENT_QUOTE_STALE when the quote has been saved since), and ' +
      'that revision must be approved (409 BOXBUILD_CLIENT_QUOTE_NOT_APPROVED otherwise, with ' +
      '`details.stage`, `details.revision` and `details.approvedRevision`).',
    security: SECURITY,
    request: { params: projectParams, body: jsonBody(clientQuoteRevisionSchema) },
    responses: {
      200: jsonResponse(
        'The quote, now published at its current revision',
        vendorClientQuoteSchema,
      ),
      400: errorResponse('Invalid project id, or the body failed validation'),
      404: errorResponse(QUOTE_404),
      409: errorResponse(
        `${STALE_409}, or the revision is not approved (BOXBUILD_CLIENT_QUOTE_NOT_APPROVED)`,
      ),
      ...ownerGateErrors,
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/withdraw`,
    tags: TAGS,
    summary: 'Withdraw the published client quote from the customer (owner)',
    description:
      "Clears the published copy: the customer no longer sees this vendor's quote, nor any of its " +
      'history. The current publication is marked withdrawn and leaves the history for good; the ' +
      'working copy and its approval are kept, and publishing again records a new revision. No ' +
      `body (an empty JSON object is accepted). ${RETRACT_NOTE}`,
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The quote, no longer published', vendorClientQuoteSchema),
      400: errorResponse('Invalid project id'),
      404: errorResponse(QUOTE_404),
      409: errorResponse(
        'Nothing is published to withdraw (BOXBUILD_CLIENT_QUOTE_NOT_PUBLISHED)',
      ),
      ...gateErrors,
      403: errorResponse(
        'Not an owner of this vendor org (withdrawing is owner-only, as publishing is)',
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: CUSTOMER_PATH,
    tags: TAGS,
    summary:
      'List the client quotes vendors have published on a box build project (customer)',
    description:
      "One entry per vendor org with a published client quote on the caller org's project, " +
      'newest publish first: the vendor org, and the published copy as it was published — its ' +
      "title, `revision` (the vendor's save count) and document (`AnyClientQuoteDocument`, " +
      "either version) — `revisionNo`, the customer's count of the publications (1, 2, …), " +
      "`feedback`, the caller org's own feedback on this revision (null until it first saves " +
      'some on it), and `history`: every revision published, newest first and the current one ' +
      'included, as `{ revisionNo, title, publishedAt, supersededAt }` (`supersededAt` null for ' +
      'the current one; withdrawn ones are left out). Read an earlier revision with GET ' +
      '…/client-quotes/{quoteId}/revisions/{revisionNo}. Never a working copy, and nothing a ' +
      'vendor saved since its last publish; a withdrawn quote is not listed. Read with the same ' +
      'permission as the forwarded quotes.',
    security: SECURITY,
    request: { params: projectParams },
    responses: {
      200: jsonResponse('The published client quotes', customerClientQuoteListSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization, or lacking the permission'),
      404: errorResponse('Box build project not found for this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_PATH}/{quoteId}/revisions/{revisionNo}`,
    tags: TAGS,
    summary: "Read one revision from a published client quote's history (customer)",
    description:
      'One revision of the history the list returns, by `revisionNo`: its title, when it was ' +
      'published and superseded (null for the current one), the document as published then, ' +
      "and `feedback`, the caller org's feedback on that revision — the live feedback for the " +
      'current revision, the feedback as it stood when it was superseded for an earlier one, ' +
      'null when none was given. Read-only: feedback is saved on the current revision alone. ' +
      "Scoped as the list is: a quote published on the caller org's own project. Read with the " +
      'same permission as the list.',
    security: SECURITY,
    request: { params: revisionParams },
    responses: {
      200: jsonResponse('The revision', customerClientQuoteRevisionSchema),
      400: errorResponse('Invalid project id, quote id or revision number'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization, or lacking the permission'),
      404: errorResponse(
        "No such revision for the caller org: a withdrawn revision, an unknown number, another org's quote or project, or a quote that is not published now (BOXBUILD_CLIENT_QUOTE_REVISION_NOT_FOUND)",
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${CUSTOMER_PATH}/{quoteId}/feedback`,
    tags: TAGS,
    summary: "Save the customer's feedback on a published client quote (customer)",
    description:
      "Stores the caller org's feedback on one vendor's published client quote, whole: a remark " +
      "per row of the published table, by the row's `key`. The rows sent replace what was " +
      'stored; text is trimmed, and a row whose text is empty is dropped, so sending every row ' +
      'with an empty text clears the feedback (it is then saved with no rows). Up to 60 rows ' +
      'per table of the published document (240 at most), counted before they are read, keys ' +
      'unique, each one a row of any of its tables (400 ' +
      'BOXBUILD_CLIENT_QUOTE_FEEDBACK_UNKNOWN_ROW naming each that is not), text up to ' +
      '2000 characters with no U+0000 and no unpaired surrogate. `expectedVersion` is the ' +
      "feedback's `version` the caller last read, 0 while the list shows none (`feedback: " +
      'null`, which is also the case once a new revision has been published): a save landed ' +
      'since is a 409 BOXBUILD_CLIENT_QUOTE_FEEDBACK_STALE with the stored version in ' +
      '`details.version`, never overwritten. The feedback is stamped with the published ' +
      'revision the customer is reading, the caller and the time, and the vendor sees it on its ' +
      'quote (`customerFeedback`). It is kept when the vendor withdraws or publishes the same ' +
      'revision again; publishing a new revision keeps it with the revision it was written on. ' +
      'It goes when the vendor deletes the quote. Owner-held unless delegated: the permission ' +
      'is the one accepting a quote takes.',
    security: SECURITY,
    request: { params: quoteParams, body: jsonBody(saveClientQuoteFeedbackSchema) },
    responses: {
      200: jsonResponse('The feedback as saved', clientQuoteFeedbackResponseSchema),
      400: errorResponse(
        'Invalid project or quote id, malformed JSON, the body failed validation (`details.issues` lists up to 50 problems as { path, message }, paths like `rows.3.text`), or a key that is not a row of the published document (BOXBUILD_CLIENT_QUOTE_FEEDBACK_UNKNOWN_ROW, the same `details.issues`)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this organization, or lacking the permission to accept quotes',
      ),
      404: errorResponse(
        "No client quote with this id is published on this project of the caller org: a wrong id, another org's project, a withdrawn or an unpublished quote (BOXBUILD_CLIENT_QUOTE_NOT_FOUND)",
      ),
      409: errorResponse(
        'Feedback was saved since `expectedVersion` was read (BOXBUILD_CLIENT_QUOTE_FEEDBACK_STALE, details.version)',
      ),
      413: errorResponse('The body is larger than the global JSON limit (BODY_LIMIT)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
