import { BOX_BUILD_CLIENT_QUOTE_STAGES } from '../../shared/constants/constants.js';
import {
  boundedArray,
  completeDiscriminatedUnion,
  completeObject,
} from '../../shared/helpers/zod-bounds.js';
import { z } from '../../shared/zod.js';

/**
 * Box build client quote schemas — the "For Customer" table of a costing workbook as the customer
 * reads it (`ClientQuoteDocument`, schemaVersion 1, or `ClientQuoteDocumentV2`, several priced
 * options side by side), the save that stores it, the approve and publish that put it in front of
 * the customer, and the reads on both sides, the customer's published revision history included.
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

export type ClientQuoteRow = z.infer<typeof clientQuoteRowSchema>;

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

// The workbook the table was imported from; null for a document written by hand.
const clientQuoteSourceSchema = completeObject({
  fileName: label(255),
  sheetName: label(100),
  importedAt: z.string().datetime({ offset: true }).nullable(),
}).nullable();

const clientQuoteDocumentShape = {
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
  source: clientQuoteSourceSchema,
};

const clientQuoteDocumentObject = z.object(clientQuoteDocumentShape).strict();

type ClientQuoteDocumentShape = z.infer<typeof clientQuoteDocumentObject>;

type IssuePath = (string | number)[];

/** Adds an issue for every key that repeats within its list. */
const checkUniqueKeys = (keys: string[], path: IssuePath, ctx: z.RefinementCtx): void => {
  const seen = new Set<string>();
  keys.forEach((value, index) => {
    if (seen.has(value)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, index, 'key'],
        message: `key "${value}" is used more than once`,
      });
    }
    seen.add(value);
  });
};

type ClientQuoteGrid = Pick<ClientQuoteDocumentShape, 'columns' | 'rows'>;

/** The table proper, at `path`: at least a column and a row, column and row keys unique, and one
 *  value per column in every row. Shared by both versions; a v2 document runs it per table. */
const checkGrid = (
  grid: ClientQuoteGrid,
  path: IssuePath,
  ctx: z.RefinementCtx,
): void => {
  if (grid.columns.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: [...path, 'columns'],
      message: 'must hold a column',
    });
  }
  if (grid.rows.length === 0) {
    ctx.addIssue({ code: 'custom', path: [...path, 'rows'], message: 'must hold a row' });
  }
  checkUniqueKeys(
    grid.columns.map((column) => column.key),
    [...path, 'columns'],
    ctx,
  );
  checkUniqueKeys(
    grid.rows.map((row) => row.key),
    [...path, 'rows'],
    ctx,
  );
  grid.rows.forEach((row, index) => {
    if (row.values.length !== grid.columns.length) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'rows', index, 'values'],
        message: `holds ${row.values.length} values; expected ${grid.columns.length}, one per column`,
      });
    }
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
  checkGrid(doc, [], ctx);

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

/** One client quote table, schemaVersion 1, as the union below reads it: the version the import
 *  produces. */
export const clientQuoteDocumentV1Schema = clientQuoteDocumentObject
  .superRefine(checkTable)
  .openapi('ClientQuoteDocument');

/** The same rules, opening by counting the document's keys as every object here does
 *  (`completeObject`): what the importer checks its own output against. */
export const clientQuoteDocumentSchema = completeObject(
  clientQuoteDocumentShape,
).superRefine(checkTable);

export type ClientQuoteDocument = z.infer<typeof clientQuoteDocumentSchema>;

// ── The document, schemaVersion 2 ───────────────────────────────────

// A v2 document prices several options of the same build side by side, each a table of the v1
// kind with its own NRE block.
export const CLIENT_QUOTE_MAX_TABLES = 4;
// Bounded far past any real rate, as the figures are.
const MAX_FX_RATE = 1e6;

/** A `group` NRE item is a heading ("Tooling/Molding") over the level-1 items right after it: it
 *  has no figure of its own, so nothing sums it or warns about it. */
export const CLIENT_QUOTE_NRE_KINDS_V2 = ['item', 'total', 'group'] as const;

export const clientQuoteNreItemV2Schema = completeObject({
  label: label(200),
  amount: nreAmount.nullable(),
  note: note(500),
  // Absent is an item.
  kind: z.enum(CLIENT_QUOTE_NRE_KINDS_V2).optional(),
  // 1 draws the item indented under the group above it. Absent is 0.
  level: z.union([z.literal(0), z.literal(1)]).optional(),
  values: boundedArray(nreAmount.nullable(), CLIENT_QUOTE_MAX_NRE_COLUMNS).optional(),
}).openapi('ClientQuoteNreItemV2');

/** One priced option of a v2 document: the v1 table's fields, under a key and a title. */
export const clientQuoteTableSchema = completeObject({
  key,
  // The option's heading ("Option 1 - Schneider As-Is").
  title: label(200),
  // Overrides the document's unit note for this table; null keeps the document's.
  unitNote: note(200).nullable(),
  columns: boundedArray(clientQuoteColumnSchema, CLIENT_QUOTE_MAX_COLUMNS),
  rows: boundedArray(clientQuoteRowSchema, CLIENT_QUOTE_MAX_ROWS),
  // The NRE block's column headings ("USD"); every NRE item's `values` follow them.
  nreColumns: boundedArray(label(40), CLIENT_QUOTE_MAX_NRE_COLUMNS),
  nreNote: note(CLIENT_QUOTE_MAX_NRE_NOTE).nullable(),
  nre: boundedArray(clientQuoteNreItemV2Schema, CLIENT_QUOTE_MAX_NRE),
  notes: boundedArray(label(1000), MAX_NOTES),
}).openapi('ClientQuoteTable');

export type ClientQuoteTable = z.infer<typeof clientQuoteTableSchema>;

const clientQuoteDocumentV2Object = z
  .object({
    schemaVersion: z.literal(2),
    currency: z.enum(CLIENT_QUOTE_CURRENCIES),
    // Shown once under the heading ("USD per finished unit"), as v1's.
    unitNote: note(200),
    // The rate the options were priced at, shown once ("1 USD = 95 INR"); null is none.
    fx: completeObject({ usdInr: z.number().positive().max(MAX_FX_RATE) }).nullable(),
    tables: boundedArray(clientQuoteTableSchema, CLIENT_QUOTE_MAX_TABLES),
    // Notes on the document as a whole, below every option.
    notes: boundedArray(label(1000), MAX_NOTES),
    source: clientQuoteSourceSchema,
  })
  .strict();

type ClientQuoteDocumentV2Shape = z.infer<typeof clientQuoteDocumentV2Object>;

/**
 * v1's rules, per table, and the ones across tables: table keys unique, and row keys unique
 * across the whole document, since the customer's feedback names a row by its key alone. Each
 * table's NRE items sit under its `nreColumns` as v1's do; a `group` heading has no figure, and a
 * level-1 item is a group's sub-item, so it must follow a group or another sub-item.
 */
const checkTables = (doc: ClientQuoteDocumentV2Shape, ctx: z.RefinementCtx): void => {
  if (doc.tables.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['tables'], message: 'must hold a table' });
  }
  checkUniqueKeys(
    doc.tables.map((table) => table.key),
    ['tables'],
    ctx,
  );
  const rowTable = new Map<string, number>();
  doc.tables.forEach((table, tableIndex) => {
    const path = ['tables', tableIndex];
    checkGrid(table, path, ctx);
    table.rows.forEach((row, index) => {
      const owner = rowTable.get(row.key);
      if (owner !== undefined && owner !== tableIndex) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'rows', index, 'key'],
          message: `key "${row.key}" is already a row of table ${owner}; row keys are unique across the document`,
        });
      }
      if (owner === undefined) rowTable.set(row.key, tableIndex);
    });

    if (table.nre.length > 0 && table.nreColumns.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, 'nreColumns'],
        message: 'must hold a column while the table has NRE items',
      });
    }
    table.nre.forEach((item, index) => {
      const itemPath = [...path, 'nre', index];
      if (item.values !== undefined && item.values.length !== table.nreColumns.length) {
        ctx.addIssue({
          code: 'custom',
          path: [...itemPath, 'values'],
          message: `holds ${item.values.length} values; expected ${table.nreColumns.length}, one per NRE column`,
        });
      }
      if (item.kind === 'group') {
        if (item.amount !== null || item.values?.some((value) => value !== null)) {
          ctx.addIssue({
            code: 'custom',
            path: itemPath,
            message: 'a group is a heading: its amount and values must be null',
          });
        }
      } else if (
        item.values !== undefined &&
        item.values.length > 0 &&
        item.amount !== item.values[0]
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [...itemPath, 'amount'],
          message: `must equal values[0], the first NRE column's figure (${item.values[0]})`,
        });
      }
      const previous = table.nre[index - 1];
      if (
        item.level === 1 &&
        !(previous && (previous.kind === 'group' || previous.level === 1))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [...itemPath, 'level'],
          message: 'a level-1 item must follow a group or another level-1 item',
        });
      }
    });
  });
};

/** Several priced options, schemaVersion 2. Saved through the same PUT as v1; never imported. */
export const clientQuoteDocumentV2Schema = clientQuoteDocumentV2Object
  .superRefine(checkTables)
  .openapi('ClientQuoteDocumentV2');

export type ClientQuoteDocumentV2 = z.infer<typeof clientQuoteDocumentV2Schema>;

/**
 * Either version, by `schemaVersion`: what a save accepts, the quote stores and every read
 * returns. A malformed document is reported against its own version alone, where a plain union
 * would answer "Invalid input" for both, and v1 keeps its exact rules.
 */
export const anyClientQuoteDocumentSchema = completeDiscriminatedUnion('schemaVersion', [
  clientQuoteDocumentV1Schema,
  clientQuoteDocumentV2Schema,
]).openapi('AnyClientQuoteDocument');

export type AnyClientQuoteDocument = z.infer<typeof anyClientQuoteDocumentSchema>;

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
    data: anyClientQuoteDocumentSchema,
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
 * Each key must be a row of the published document, of any of its tables, which the service
 * checks against it; keys being unique, that also holds the count to the document's rows (60 a
 * table).
 * `expectedVersion` is the feedback's `version` the customer last read (0 while there is none);
 * when another save has landed since, this one is refused (409
 * BOXBUILD_CLIENT_QUOTE_FEEDBACK_STALE) rather than overwriting it.
 */
export const saveClientQuoteFeedbackSchema = z
  .object({
    rows: boundedArray(
      clientQuoteFeedbackRowSchema,
      CLIENT_QUOTE_MAX_ROWS * CLIENT_QUOTE_MAX_TABLES,
    ),
    expectedVersion: z.number().int().min(0),
  })
  .strict()
  .superRefine(({ rows }, ctx) =>
    checkUniqueKeys(
      rows.map((row) => row.key),
      ['rows'],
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
    data: anyClientQuoteDocumentSchema,
    // The revision approved, when, and by whom; all null while the quote is a draft.
    approvedRevision: z.number().int().nullable(),
    approvedAt: z.string().datetime().nullable(),
    approvedBy: memberNameSchema.nullable(),
    // The revision the customer has, since when, and who published it; null while nothing is.
    publishedRevision: z.number().int().nullable(),
    // The same publication as the customer counts it, 1, 2, … per publish of a new revision;
    // null while nothing is published.
    publishedRevisionNo: z.number().int().nullable(),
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
    data: clientQuoteDocumentV1Schema,
    warnings: z.array(z.string()),
  })
  .openapi('ClientQuoteImport');

export type ClientQuoteImport = z.infer<typeof clientQuoteImportSchema>;

/** One entry of a quote's published history as the customer lists it. */
export const clientQuoteHistoryEntrySchema = z
  .object({
    revisionNo: z.number().int(),
    title: z.string(),
    publishedAt: z.string().datetime(),
    // When a later revision replaced it; null for the current one.
    supersededAt: z.string().datetime().nullable(),
  })
  .openapi('ClientQuoteHistoryEntry');

export type ClientQuoteHistoryEntry = z.infer<typeof clientQuoteHistoryEntrySchema>;

/** One vendor's PUBLISHED quote, as the customer reads it: the published copy, never the working
 *  one. */
export const customerClientQuoteSchema = z
  .object({
    id: z.string().uuid(),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // The title, revision and document as they were published. `revision` is the vendor's
    // internal save count; `revisionNo` is the customer's: 1 for the first publish, then one up
    // for every publish of a new revision.
    title: z.string(),
    revision: z.number().int(),
    revisionNo: z.number().int(),
    publishedAt: z.string().datetime(),
    data: anyClientQuoteDocumentSchema,
    // The caller org's own feedback on this quote; null until it first saves some, and again
    // once a new revision is published (the earlier feedback stays with its revision).
    feedback: clientQuoteFeedbackSchema.nullable(),
    // Every revision published, newest first, the current one included; a withdrawn one is not.
    history: z.array(clientQuoteHistoryEntrySchema),
  })
  .openapi('CustomerClientQuote');

export type CustomerClientQuote = z.infer<typeof customerClientQuoteSchema>;

export const customerClientQuoteListSchema = z
  .object({ quotes: z.array(customerClientQuoteSchema) })
  .openapi('CustomerClientQuoteList');

export type CustomerClientQuoteList = z.infer<typeof customerClientQuoteListSchema>;

/** One published revision of a quote, as the customer reads it from the history: the document as
 *  published then, and the feedback the customer had given on it — the live feedback for the
 *  current revision, the feedback kept when it was superseded for an earlier one. */
export const customerClientQuoteRevisionSchema = z
  .object({
    revision: z.object({
      revisionNo: z.number().int(),
      title: z.string(),
      publishedAt: z.string().datetime(),
      supersededAt: z.string().datetime().nullable(),
      data: anyClientQuoteDocumentSchema,
      feedback: clientQuoteFeedbackSchema.nullable(),
    }),
  })
  .openapi('CustomerClientQuoteRevision');

export type CustomerClientQuoteRevision = z.infer<
  typeof customerClientQuoteRevisionSchema
>;
