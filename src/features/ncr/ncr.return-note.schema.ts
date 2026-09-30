import { VENDOR_RETURN_NOTE_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { addressSnapshotSchema } from '../orders/orders.schema.js';

export { VENDOR_RETURN_NOTE_TYPES };
export type { VendorReturnNoteType } from '../../shared/constants/constants.js';

/** One note holds one carton's worth of reports; a few dozen is already a large return. */
const MAX_NCRS_PER_NOTE = 50;

// --- Request Schemas --------------------------------------------------------

/**
 * Issue a note for NCRs whose material is going back to its vendor.
 *
 * Only the reports and the ask are supplied. Vendor, project, parts, lots and quantities are
 * read off the reports server-side, which is what stops a note from describing a carton other
 * than the one the NCRs condemned.
 */
export const createVendorReturnNoteSchema = z
  .object({
    noteType: z.enum(VENDOR_RETURN_NOTE_TYPES, {
      error: 'Choose whether this is a return or a replacement note',
    }),
    ncrIds: z
      .array(z.string().uuid())
      .min(1, 'Pick at least one NCR to return')
      .max(MAX_NCRS_PER_NOTE, `A note can list at most ${MAX_NCRS_PER_NOTE} NCRs`)
      .refine((ids) => new Set(ids).size === ids.length, 'The same NCR is listed twice'),
    remarks: z.string().trim().max(1000).nullish(),
  })
  .strict();
export type CreateVendorReturnNoteInput = z.infer<typeof createVendorReturnNoteSchema>;

export const listVendorReturnNotesQuerySchema = z.object({
  search: z.string().optional(),
  noteType: z.enum(VENDOR_RETURN_NOTE_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListVendorReturnNotesQuery = z.infer<typeof listVendorReturnNotesQuerySchema>;

export const listEligibleNcrsQuerySchema = z.object({
  search: z.string().optional(),
  // Only the reports that can share a note with this one, i.e. from the same inward. Sent by the
  // "Create return note" button on an NCR's own page.
  ncrId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListEligibleNcrsQuery = z.infer<typeof listEligibleNcrsQuerySchema>;

// --- Response Schemas -------------------------------------------------------

/**
 * One line of a note: one NCR, read through its inspection to the receipt it condemned.
 *
 * `quantity` is what the inspection failed, which is exactly what it put into `rejected` and so
 * exactly what a return-to-vendor disposition sends back.
 */
export const vendorReturnNoteLineSchema = z
  .object({
    ncrId: z.string().uuid(),
    ncrNumber: z.string(),
    iqcTaskNumber: z.string(),
    materialKind: z.string(),
    mpn: z.string().nullable(),
    manufacturer: z.string().nullable(),
    lotNumber: z.string().nullable(),
    manufacturerLotCode: z.string().nullable(),
    dateCode: z.string().nullable(),
    grnNumber: z.string(),
    inwardNumber: z.string(),
    poNumber: z.string().nullable(),
    quantity: z.number().int(),
    severity: z.string(),
    defect: z.string(),
  })
  .openapi('VendorReturnNoteLine');
export type VendorReturnNoteLine = z.infer<typeof vendorReturnNoteLineSchema>;

const noteHeaderShape = {
  id: z.string().uuid(),
  noteNumber: z.string(),
  noteType: z.enum(VENDOR_RETURN_NOTE_TYPES),
  vendorOrgId: z.string().uuid().nullable(),
  vendorName: z.string(),
  projectId: z.string().uuid().nullable(),
  projectName: z.string().nullable(),
  remarks: z.string().nullable(),
  createdByName: z.string(),
  createdAt: z.string(),
  lineCount: z.number().int(),
  totalQuantity: z.number().int(),
};

export const vendorReturnNoteSummarySchema = z
  .object(noteHeaderShape)
  .openapi('VendorReturnNoteSummary');
export type VendorReturnNoteSummary = z.infer<typeof vendorReturnNoteSummarySchema>;

export const vendorReturnNoteResponseSchema = z
  .object({
    ...noteHeaderShape,
    // The issuing org's name, printed as the sender on the note.
    orgName: z.string(),
    // Frozen at issue. Null when there was none on record to print.
    vendorAddress: addressSnapshotSchema.nullable(),
    senderAddress: addressSnapshotSchema.nullable(),
    lines: z.array(vendorReturnNoteLineSchema),
  })
  .openapi('VendorReturnNoteResponse');
export type VendorReturnNoteResponse = z.infer<typeof vendorReturnNoteResponseSchema>;

export const vendorReturnNoteListResponseSchema = z
  .object({
    items: z.array(vendorReturnNoteSummarySchema),
    total: z.number().int(),
  })
  .openapi('VendorReturnNoteListResponse');
export type VendorReturnNoteListResponse = z.infer<
  typeof vendorReturnNoteListResponseSchema
>;

/**
 * An NCR a note may be issued for: its disposition is an approved return to the vendor and it is
 * not on a note yet.
 *
 * `inwardId` is what the picker groups by: one note covers one inward, so two reports may share a
 * note exactly when they came in on the same receipt.
 */
export const eligibleReturnNcrSchema = vendorReturnNoteLineSchema
  .extend({
    status: z.string(),
    inwardId: z.string().uuid(),
    vendorOrgId: z.string().uuid().nullable(),
    vendorName: z.string(),
    projectId: z.string().uuid().nullable(),
    projectName: z.string().nullable(),
    dispositionApprovedAt: z.string().nullable(),
  })
  .openapi('EligibleReturnNcr');
export type EligibleReturnNcr = z.infer<typeof eligibleReturnNcrSchema>;

export const eligibleReturnNcrListResponseSchema = z
  .object({
    items: z.array(eligibleReturnNcrSchema),
    total: z.number().int(),
  })
  .openapi('EligibleReturnNcrListResponse');
export type EligibleReturnNcrListResponse = z.infer<
  typeof eligibleReturnNcrListResponseSchema
>;
