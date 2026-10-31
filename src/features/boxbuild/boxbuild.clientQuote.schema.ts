import { BOX_BUILD_CLIENT_QUOTE_STAGES } from '../../shared/constants/constants.js';
import { boundedArray, completeObject } from '../../shared/helpers/zod-bounds.js';
import { z } from '../../shared/zod.js';

/**
 * Box build client quote schemas — the "For Customer" table of a costing workbook as the customer
 * reads it (`ClientQuoteDocument`, schemaVersion 1), the save that stores it, the approve and
 * publish that put it in front of the customer, and the reads on both sides.
 *
 * The document is the table both sides render: cost elements down the side, one column per SKU
 * (and its discounted companion) across, a remark per row, and the one-time NRE below, in a column
 * per currency the sheet prices it in. It is imported from the workbook
 * (boxbuild.clientQuote.import.ts), not derived from the costing sheets, and the customer sees
 * exactly its figures and nothing of the costing behind them.
 *
 * Every object is strict and every list counted before its items are parsed
 * (shared/helpers/zod-bounds.ts). Strings are trimmed, and none may carry a NUL or an unpaired
 * surrogate: Postgres stores neither a NUL in text nor a \u0000 or a lone \uD800 in jsonb, so one
 * let through would end the save in a 500 instead of a 400 naming the field.
 */

// ── Building blocks ─────────────────────────────────────────────────

const withoutNul = (value: string): boolean => !value.includes('\u0000');
const NO_NUL = 'must not contain the NUL character (U+0000)';
// `String.prototype.isWellFormed`, which the ES2022 typings this project builds against lack: in
// a /u pattern a surrogate pair is one character, so only an unpaired surrogate matches \p{Cs}.
const isWellFormed = (value: string): boolean => !/\p{Cs}/u.test(value);
const NOT_WELL_FORMED = 'must not contain an unpaired surrogate (malformed UTF-16)';

/** Text the table shows as a name: trimmed, and never blank. */
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(withoutNul, NO_NUL)
    .refine(isWellFormed, NOT_WELL_FORMED);
/** Text that may be empty: a remark, an NRE note, the unit note. */
const note = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(withoutNul, NO_NUL)
    .refine(isWellFormed, NOT_WELL_FORMED);
/** What the renderer keys a column or row by; unique within its list. */
const key = z
  .string()
  .regex(/^[a-z0-9-]{1,60}$/, 'must be 1 to 60 lower-case letters, digits or hyphens');

// A price per finished unit or a one-time charge. Bounded far past any real one, so a stray
// exponent in a workbook cannot reach the renderer as a 300-digit figure.
const MAX_AMOUNT = 1e12;
const figure = z.number().min(-MAX_AMOUNT).max(MAX_AMOUNT);

// The Schneider workbook has 8 columns, 12 rows and 11 NRE items priced in 2 currencies; the
// importer refuses a table past these bounds rather than truncating it
// (boxbuild.clientQuote.import.ts).
export const CLIENT_QUOTE_MAX_COLUMNS = 16;
export const CLIENT_QUOTE_MAX_ROWS = 60;
export const CLIENT_QUOTE_MAX_NRE = 40;
export const CLIENT_QUOTE_MAX_NRE_COLUMNS = 4;
export const CLIENT_QUOTE_MAX_NRE_NOTE = 200;
const MAX_NOTES = 20;

export const CLIENT_QUOTE_CURRENCIES = ['INR', 'USD'] as const;
/** `subtotal` and `total` rows are drawn heavier. Their figures are the sheet's own: nothing here
 *  adds them up, and the importer only warns when they disagree with the rows above. */
export const CLIENT_QUOTE_ROW_KINDS = ['item', 'subtotal', 'total'] as const;
/** A `total` NRE item is the sheet's own total row, drawn as one; like the table's totals, its
 *  figures are the sheet's. */
export const CLIENT_QUOTE_NRE_KINDS = ['item', 'total'] as const;

// ── The document ────────────────────────────────────────────────────

export const clientQuoteColumnSchema = completeObject({
  key,
  label: label(120),
  // A discounted companion of a SKU column: the renderer tints it.
  discounted: z.boolean(),
}).openapi('ClientQuoteColumn');

export const clientQuoteRowSchema = completeObject({
  key,
  label: label(200),
  kind: z.enum(CLIENT_QUOTE_ROW_KINDS),
  // One per column, in column order; null is an empty cell. May be 0 or negative (a discount).
  values: boundedArray(figure.nullable(), CLIENT_QUOTE_MAX_COLUMNS),
  remark: note(500),
}).openapi('ClientQuoteRow');

// A one-time charge. Never negative.
const nreAmount = z.number().min(0).max(MAX_AMOUNT);

export const clientQuoteNreItemSchema = completeObject({
  label: label(200),
  // The first NRE column's figure, which a reader that knows nothing of the columns shows. Null
  // while the item is not priced; `note` then carries the sheet's text for it ("TBD").
  amount: nreAmount.nullable(),
  note: note(500),
  // Absent is an item.
  kind: z.enum(CLIENT_QUOTE_NRE_KINDS).optional(),
  // One figure per NRE column, in `nreColumns` order; null where the item has none in a column.
  // Absent on documents saved before NRE columns existed, which show `amount` alone.
  values: boundedArray(nreAmount.nullable(), CLIENT_QUOTE_MAX_NRE_COLUMNS).optional(),
}).openapi('ClientQuoteNreItem');

const clientQuoteDocumentObject = completeObject({
  schemaVersion: z.literal(1),
  currency: z.enum(CLIENT_QUOTE_CURRENCIES),
  // Shown under the table heading ("INR per finished unit"): the currency is said once there,
  // not in every cell.
  unitNote: note(200),
  columns: boundedArray(clientQuoteColumnSchema, CLIENT_QUOTE_MAX_COLUMNS),
  rows: boundedArray(clientQuoteRowSchema, CLIENT_QUOTE_MAX_ROWS),
  // The NRE block's column headings ("INR", "USD"); absent is one INR column.
  nreColumns: boundedArray(label(40), CLIENT_QUOTE_MAX_NRE_COLUMNS).optional(),
  // Shown beside the NRE heading ("1 USD = 96 INR"); absent or empty is none.
  nreNote: note(CLIENT_QUOTE_MAX_NRE_NOTE).optional(),
  nre: boundedArray(clientQuoteNreItemSchema, CLIENT_QUOTE_MAX_NRE),
  notes: boundedArray(label(1000), MAX_NOTES),
  // The workbook the table was imported from; null for a document written by hand.
  source: completeObject({
    fileName: label(255),
    sheetName: label(100),
    importedAt: z.string().datetime({ offset: true }).nullable(),
  }).nullable(),
});

type ClientQuoteDocumentShape = z.infer<typeof clientQuoteDocumentObject>;

/** Adds an issue for every key that repeats within its list. */
const checkUniqueKeys = (keys: string[], path: string, ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  keys.forEach((value, index) => {
    if (seen.has(value)) {
      ctx.addIssue({
        code: 'custom',
        path: [path, index, 'key'],
        message: `key "${value}" is used more than once`,
      });
    }
    seen.add(value);
  });
};

/**
 * The rules across the document, checked once its shape is valid: a table with no column or no
 * row has nothing to show, the renderer keys columns and rows by `key`, and it lays each row's
 * values under the columns by position — a row one value short would shift every figure after
 * the gap into the wrong SKU. The NRE block is laid out the same way under its own columns, and
 * an item's `amount` is what older readers show for it, so it must be the first column's figure.
 */
const checkTable = (doc: ClientQuoteDocumentShape, ctx: z.RefinementCtx): void => {
  if (doc.columns.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['columns'], message: 'must hold a column' });
  }
  if (doc.rows.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['rows'], message: 'must hold a row' });
  }
  checkUniqueKeys(
    doc.columns.map((column) => column.key),
    'columns',
    ctx,
  );
  checkUniqueKeys(
    doc.rows.map((row) => row.key),
    'rows',
    ctx,
  );
  doc.rows.forEach((row, index) => {
    if (row.values.length !== doc.columns.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['rows', index, 'values'],
        message: `holds ${row.values.length} values; expected ${doc.columns.length}, one per column`,
      });
    }
  });

  if (doc.nreColumns?.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['nreColumns'],
      message: 'must hold a column; leave it out for one INR column',
    });
  }
  const nreColumns = doc.nreColumns?.length || 1;
  doc.nre.forEach((item, index) => {
    if (item.values === undefined) return;
    if (item.values.length !== nreColumns) {
      ctx.addIssue({
        code: 'custom',
        path: ['nre', index, 'values'],
        message: `holds ${item.values.length} values; expected ${nreColumns}, one per NRE column`,
      });
    }
    if (item.values.length > 0 && item.amount !== item.values[0]) {
      ctx.addIssue({
        code: 'custom',
        path: ['nre', index, 'amount'],
        message: `must equal values[0], the first NRE column's figure (${item.values[0]})`,
      });
    }
  });
};

/** One client quote table, schemaVersion 1 — what a save stores and every read returns. */
export const clientQuoteDocumentSchema = clientQuoteDocumentObject
  .superRefine(checkTable)
  .openapi('ClientQuoteDocument');

export type ClientQuoteDocument = z.infer<typeof clientQuoteDocumentSchema>;

// ── Requests ────────────────────────────────────────────────────────

/**
 * Store the vendor's working copy whole: the first save creates it (revision 1, draft), every
 * later one replaces it as revision + 1 and drops it back to draft, clearing any approval — what
 * was approved is no longer what is stored. `expectedRevision` is the revision the client last
 * read; when the stored one has moved on the save is refused (409 BOXBUILD_CLIENT_QUOTE_STALE)
 * rather than overwriting someone else's save. Left out, the save replaces whatever is stored.
 * The published copy is never touched by a save.
 */
export const saveClientQuoteSchema = z
  .object({
    title: label(200),
    data: clientQuoteDocumentSchema,
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict()
  .openapi('SaveClientQuote');

export type SaveClientQuoteInput = z.infer<typeof saveClientQuoteSchema>;

/**
 * The revision the caller reviewed, which approve and publish act on: when the quote has been
 * saved since, either is refused (409 BOXBUILD_CLIENT_QUOTE_STALE) rather than approving or
 * publishing a revision nobody looked at. Required on both.
 */
export const clientQuoteRevisionSchema = z
  .object({ expectedRevision: z.number().int().min(1) })
  .strict()
  .openapi('ClientQuoteRevision');

export type ClientQuoteRevisionInput = z.infer<typeof clientQuoteRevisionSchema>;

// The most feedback the customer may write on one row of the published table.
export const CLIENT_QUOTE_MAX_FEEDBACK_TEXT = 2_000;

/** One row's feedback, by the row's key in the published document. Empty text is no feedback. */
export const clientQuoteFeedbackRowSchema = completeObject({
  key,
  text: note(CLIENT_QUOTE_MAX_FEEDBACK_TEXT),
}).openapi('ClientQuoteFeedbackRow');

export type ClientQuoteFeedbackRow = z.infer<typeof clientQuoteFeedbackRowSchema>;

/** The feedback as stored on the quote: the rows that have some, in the order sent. */
export type StoredClientQuoteFeedback = { rows: ClientQuoteFeedbackRow[] };

/**
 * The customer's feedback on one vendor's published quote, saved whole: the rows sent replace what
 * was stored, and a row with empty text is dropped, so sending every row with '' clears it all.
 * Each key must be a row of the published document, which the service checks against it.
 * `expectedVersion` is the feedback's `version` the customer last read (0 while there is none);
 * when another save has landed since, this one is refused (409
 * BOXBUILD_CLIENT_QUOTE_FEEDBACK_STALE) rather than overwriting it.
 */
export const saveClientQuoteFeedbackSchema = z
  .object({
    rows: boundedArray(clientQuoteFeedbackRowSchema, CLIENT_QUOTE_MAX_ROWS),
    expectedVersion: z.number().int().min(0),
  })
  .strict()
  .superRefine(({ rows }, ctx) =>
    checkUniqueKeys(
      rows.map((row) => row.key),
      'rows',
      ctx,
    ),
  )
  .openapi('SaveClientQuoteFeedback');

export type SaveClientQuoteFeedbackInput = z.infer<typeof saveClientQuoteFeedbackSchema>;

// ── Responses ───────────────────────────────────────────────────────

/** A member as a quote names them — the name only, never the email. Null where the member never
 *  set one. */
const memberNameSchema = z.object({ name: z.string().nullable() });

/** The customer's feedback on a published quote, as both sides read it. */
export const clientQuoteFeedbackSchema = z
  .object({
    // Counts the customer's saves; the next save sends it back as `expectedVersion`.
    version: z.number().int(),
    // The published revision the customer was reading when they saved: a later publish keeps
    // the feedback, which then speaks of an earlier revision.
    revision: z.number().int(),
    // The rows with feedback, by key; empty once the customer has cleared every row.
    rows: z.array(z.object({ key: z.string(), text: z.string() })),
    updatedAt: z.string().datetime(),
    updatedBy: memberNameSchema.nullable(),
  })
  .openapi('ClientQuoteFeedback');

export type ClientQuoteFeedback = z.infer<typeof clientQuoteFeedbackSchema>;

export const clientQuoteFeedbackResponseSchema = z
  .object({ feedback: clientQuoteFeedbackSchema })
  .openapi('ClientQuoteFeedbackResponse');

export type ClientQuoteFeedbackResponse = z.infer<
  typeof clientQuoteFeedbackResponseSchema
>;

/** The vendor's client quote on a project: its working copy whole, where its approval stands and
 *  where the published copy stands. */
export const vendorClientQuoteSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    vendorOrgId: z.string().uuid(),
    title: z.string(),
    stage: z.enum(BOX_BUILD_CLIENT_QUOTE_STAGES),
    // Every save is a new revision; the one approve, publish and the next save send back as
    // `expectedRevision`.
    revision: z.number().int(),
    data: clientQuoteDocumentSchema,
    // The revision approved, when, and by whom; all null while the quote is a draft.
    approvedRevision: z.number().int().nullable(),
    approvedAt: z.string().datetime().nullable(),
    approvedBy: memberNameSchema.nullable(),
    // The revision the customer has, since when, and who published it; null while nothing is.
    publishedRevision: z.number().int().nullable(),
    publishedAt: z.string().datetime().nullable(),
    publishedBy: memberNameSchema.nullable(),
    // True when a copy is published and the working copy has been saved since: the customer is
    // a revision behind. False while nothing is published.
    hasUnpublishedChanges: z.boolean(),
    updatedBy: memberNameSchema.nullable(),
    createdAt: z.string().datetime(),
    // When the working copy was last saved. Approving, publishing and withdrawing do not move it.
    updatedAt: z.string().datetime(),
    // The customer's feedback on the published copy; null until they first save some. Kept
    // through a withdraw and a republish.
    customerFeedback: clientQuoteFeedbackSchema.nullable(),
  })
  .openapi('VendorClientQuote');

export type VendorClientQuote = z.infer<typeof vendorClientQuoteSchema>;

export const vendorClientQuoteResponseSchema = z
  .object({ quote: vendorClientQuoteSchema.nullable() })
  .openapi('VendorClientQuoteResponse');

export type VendorClientQuoteResponse = z.infer<typeof vendorClientQuoteResponseSchema>;

/** A workbook's For Customer table, parsed and not stored: what the import returns for the vendor
 *  to review before saving it. `warnings` are things worth a look that do not stop the import. */
export const clientQuoteImportSchema = z
  .object({
    data: clientQuoteDocumentSchema,
    warnings: z.array(z.string()),
  })
  .openapi('ClientQuoteImport');

export type ClientQuoteImport = z.infer<typeof clientQuoteImportSchema>;

/** One vendor's PUBLISHED quote, as the customer reads it: the published copy, never the working
 *  one. */
export const customerClientQuoteSchema = z
  .object({
    id: z.string().uuid(),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // The title, revision and document as they were published.
    title: z.string(),
    revision: z.number().int(),
    publishedAt: z.string().datetime(),
    data: clientQuoteDocumentSchema,
    // The caller org's own feedback on this quote; null until it first saves some.
    feedback: clientQuoteFeedbackSchema.nullable(),
  })
  .openapi('CustomerClientQuote');

export type CustomerClientQuote = z.infer<typeof customerClientQuoteSchema>;

export const customerClientQuoteListSchema = z
  .object({ quotes: z.array(customerClientQuoteSchema) })
  .openapi('CustomerClientQuoteList');

export type CustomerClientQuoteList = z.infer<typeof customerClientQuoteListSchema>;
