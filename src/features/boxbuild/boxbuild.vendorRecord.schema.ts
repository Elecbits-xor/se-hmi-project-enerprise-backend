import {
  BOX_BUILD_VENDOR_RECORD_KINDS,
  type BoxBuildVendorRecordKind,
} from '../../shared/constants/constants.js';
import { boundedArray, completeObject } from '../../shared/helpers/zod-bounds.js';
import { z } from '../../shared/zod.js';
import {
  checkUniqueKeys,
  count,
  heading,
  httpsLink,
  isoDate,
  key,
  money,
  quantity,
  recordLinkSchema,
  text,
} from './boxbuild.clientReport.schema.js';

/**
 * Box build vendor record schemas — the vendor's own record of a build it made, which the
 * customer never reads: the sourcing journey (`SourcingRecordV1`), with each supplier, document
 * and amount as written on it, and the index of every source document (`DocumentIndexV1`). One of
 * each per (project, vendor org); a save replaces the document whole.
 *
 * Unlike the client reports these do name suppliers and carry prices, so they are mounted on the
 * vendor router only. The building blocks are the client reports', so the same rules hold: every
 * object is strict, every list is counted before its items are parsed, strings are trimmed and
 * bounded, and links are https only.
 */

const currency = z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code such as INR');

const factSchema = completeObject({
  label: heading(100),
  value: heading(200),
  note: text(300).nullable(),
});

// ── Sourcing record ─────────────────────────────────────────────────

/** What a sourcing document is, in the order a purchase usually produces them. */
export const VENDOR_RECORD_SOURCING_EVENT_TYPES = [
  'quote',
  'proforma',
  'purchase_order',
  'contract',
  'commercial_invoice',
  'bill_of_entry',
  'tax_invoice',
  'delivery',
  'inspection',
  'payment',
  'freight',
  'sample',
  'other',
] as const;

export const VENDOR_RECORD_WORKSTREAM_STATUSES = [
  'delivered',
  'partial',
  'in_progress',
  'cancelled',
  'reference',
] as const;

// Amounts are as the document states them; `total` is the document's own total, never derived
// here, so a record shows what was paid even where the lines do not add up to it.
const sourcingEventSchema = completeObject({
  key,
  date: isoDate.nullable(),
  type: z.enum(VENDOR_RECORD_SOURCING_EVENT_TYPES),
  number: text(200).nullable(),
  description: text(1000),
  qty: quantity.nullable(),
  unit: text(20).nullable(),
  amount: money.nullable(),
  tax: money.nullable(),
  total: money.nullable(),
  currency: currency.nullable(),
  url: httpsLink(1000).nullable(),
  note: text(500).nullable(),
});

const sourcingRecordObject = completeObject({
  schemaVersion: z.literal(1),
  title: heading(300),
  subtitle: text(500).nullable(),
  asOf: isoDate,
  facts: boundedArray(factSchema, 16),
  // One per thing bought: a part kit, a tool, a service. Its events are the documents it made,
  // oldest first.
  workstreams: boundedArray(
    completeObject({
      key,
      title: heading(200),
      category: heading(100),
      supplier: text(200).nullable(),
      country: text(100).nullable(),
      scope: text(1000).nullable(),
      status: z.enum(VENDOR_RECORD_WORKSTREAM_STATUSES),
      events: boundedArray(sourcingEventSchema, 100),
      note: text(1000).nullable(),
    }),
    40,
  ),
  // Shipments cleared through customs, with what clearing each one cost.
  imports: boundedArray(
    completeObject({
      key,
      title: heading(200),
      mode: text(50).nullable(),
      origin: text(100).nullable(),
      arrivalDate: isoDate.nullable(),
      awb: text(100).nullable(),
      boe: text(100).nullable(),
      boeDate: isoDate.nullable(),
      packages: text(200).nullable(),
      declaredValue: money.nullable(),
      declaredCurrency: currency.nullable(),
      charges: boundedArray(
        completeObject({
          label: heading(200),
          amount: money,
          currency,
          note: text(300).nullable(),
        }),
        20,
      ),
      note: text(1000).nullable(),
      links: boundedArray(recordLinkSchema, 20),
    }),
    30,
  ),
  // The customer's orders the build was made against.
  clientOrders: boundedArray(
    completeObject({
      key,
      date: isoDate.nullable(),
      number: text(200).nullable(),
      buyer: text(200).nullable(),
      description: text(1000),
      qty: quantity.nullable(),
      unitPrice: money.nullable(),
      amount: money.nullable(),
      currency: currency.nullable(),
      url: httpsLink(1000).nullable(),
      note: text(500).nullable(),
    }),
    30,
  ),
  // What each cost head was quoted at against what the documents say it cost.
  totals: boundedArray(
    completeObject({
      key,
      label: heading(200),
      currency,
      quoted: money.nullable(),
      actual: money.nullable(),
      basis: text(300).nullable(),
      note: text(500).nullable(),
    }),
    40,
  ),
  notes: boundedArray(text(1000), 10),
});

type SourcingRecordShape = z.infer<typeof sourcingRecordObject>;

/** Row keys are unique per list; event keys across the whole record, as the page links to one. */
const checkSourcingRecord = (doc: SourcingRecordShape, ctx: z.RefinementCtx): void => {
  checkUniqueKeys(doc.workstreams, ['workstreams'], ctx);
  checkUniqueKeys(doc.imports, ['imports'], ctx);
  checkUniqueKeys(doc.clientOrders, ['clientOrders'], ctx);
  checkUniqueKeys(doc.totals, ['totals'], ctx);
  const events = new Set<string>();
  doc.workstreams.forEach((stream, index) =>
    checkUniqueKeys(stream.events, ['workstreams', index, 'events'], ctx, events),
  );
};

export const sourcingRecordV1Schema = sourcingRecordObject
  .superRefine(checkSourcingRecord)
  .openapi('SourcingRecordV1');

export type SourcingRecordV1 = z.infer<typeof sourcingRecordV1Schema>;

// ── Document index ──────────────────────────────────────────────────

// A real project's two shared folders hold ~1,500 files; the bound leaves room for a larger one.
const MAX_INDEXED_DOCUMENTS = 4000;

const documentIndexObject = completeObject({
  schemaVersion: z.literal(1),
  title: heading(300),
  asOf: isoDate,
  // The folders the index was taken from.
  roots: boundedArray(
    completeObject({
      key,
      label: heading(200),
      url: httpsLink(1000),
      note: text(300).nullable(),
    }),
    10,
  ),
  categories: boundedArray(
    completeObject({ key, label: heading(200), description: text(500).nullable() }),
    60,
  ),
  documents: boundedArray(
    completeObject({
      // The file's id in the store it lives in, which is stable where its name and path are not.
      id: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,200}$/, 'must be 1 to 200 letters, digits, - or _'),
      title: heading(500),
      // Where it sits under its root, folder by folder.
      path: text(1000),
      category: key,
      type: text(100),
      sizeBytes: count.nullable(),
      date: isoDate.nullable(),
      url: httpsLink(1000),
      // Whether the customer's record links it too: a test report yes, an invoice never.
      customerVisible: z.boolean(),
      note: text(300).nullable(),
    }),
    MAX_INDEXED_DOCUMENTS,
  ),
  notes: boundedArray(text(1000), 10),
});

type DocumentIndexShape = z.infer<typeof documentIndexObject>;

/** Every document is filed under a category the index names, and each is listed once. */
const checkDocumentIndex = (doc: DocumentIndexShape, ctx: z.RefinementCtx): void => {
  checkUniqueKeys(doc.roots, ['roots'], ctx);
  checkUniqueKeys(doc.categories, ['categories'], ctx);
  const categories = new Set(doc.categories.map((category) => category.key));
  const ids = new Set<string>();
  doc.documents.forEach((document, index) => {
    if (!categories.has(document.category)) {
      ctx.addIssue({
        code: 'custom',
        path: ['documents', index, 'category'],
        message: `category "${document.category}" is not one of the index's categories`,
      });
    }
    if (ids.has(document.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['documents', index, 'id'],
        message: `id "${document.id}" is listed more than once`,
      });
    }
    ids.add(document.id);
  });
};

export const documentIndexV1Schema = documentIndexObject
  .superRefine(checkDocumentIndex)
  .openapi('DocumentIndexV1');

export type DocumentIndexV1 = z.infer<typeof documentIndexV1Schema>;

/** A vendor record's document; which one is said by the record's `kind`. */
export const vendorRecordDataSchema = z
  .union([sourcingRecordV1Schema, documentIndexV1Schema])
  .openapi('VendorRecordData');

export type VendorRecordData = z.infer<typeof vendorRecordDataSchema>;

// ── Requests ────────────────────────────────────────────────────────

export const vendorRecordKindSchema = z.enum(BOX_BUILD_VENDOR_RECORD_KINDS);

/**
 * Store a record whole: the first save creates it at revision 1, every later one replaces it as
 * revision + 1. With `expectedRevision`, only over that revision (409
 * BOXBUILD_VENDOR_RECORD_STALE otherwise).
 */
const saveRecordSchema = <T extends z.ZodType>(data: T) =>
  z
    .object({
      title: heading(200),
      data,
      expectedRevision: z.number().int().min(1).optional(),
    })
    .strict();

export const saveSourcingRecordSchema =
  saveRecordSchema(sourcingRecordV1Schema).openapi('SaveSourcingRecord');
export const saveDocumentIndexSchema =
  saveRecordSchema(documentIndexV1Schema).openapi('SaveDocumentIndex');

export type SaveVendorRecordInput =
  | z.infer<typeof saveSourcingRecordSchema>
  | z.infer<typeof saveDocumentIndexSchema>;

/** The save body each kind is validated against, chosen by the path's `:kind`. */
export const saveVendorRecordSchemas: Record<
  BoxBuildVendorRecordKind,
  z.ZodType<SaveVendorRecordInput>
> = {
  sourcing: saveSourcingRecordSchema,
  documents: saveDocumentIndexSchema,
};

// ── Responses ───────────────────────────────────────────────────────

export const vendorRecordSchema = z
  .object({
    id: z.string().uuid(),
    kind: vendorRecordKindSchema,
    title: z.string(),
    // The token the next save sends back as `expectedRevision`.
    revision: z.number().int(),
    updatedAt: z.string().datetime(),
    // Who saved the current revision; null once they have left the org.
    updatedBy: z.object({ name: z.string().nullable() }).nullable(),
    // A `SourcingRecordV1` or a `DocumentIndexV1`, by kind.
    data: vendorRecordDataSchema,
  })
  .openapi('VendorRecord');

export type VendorRecord = z.infer<typeof vendorRecordSchema>;

/** The org's record of a kind; null until the first save. */
export const vendorRecordResponseSchema = z
  .object({ record: vendorRecordSchema.nullable() })
  .openapi('VendorRecordResponse');

export type VendorRecordResponse = z.infer<typeof vendorRecordResponseSchema>;

export const savedVendorRecordResponseSchema = z
  .object({ record: vendorRecordSchema })
  .openapi('SavedVendorRecordResponse');

export type SavedVendorRecordResponse = z.infer<typeof savedVendorRecordResponseSchema>;
