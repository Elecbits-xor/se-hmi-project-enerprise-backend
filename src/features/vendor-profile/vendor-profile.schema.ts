import { z } from '../../shared/zod.js';
import type {
  VendorBasicDetails,
  VendorCommercialTerms,
  VendorCompliance,
  VendorContactJson,
  VendorDocuments,
  VendorNotes,
} from '../../db/schema/vendor.js';

/**
 * Request + response schemas for the vendor profile (Zod). One `vendor_profiles` row holds the
 * common data grouped into sections; the services a vendor offers are separate
 * `vendor_service_offerings` rows. Both request and response are Zod so the docs and TS types
 * can't drift.
 *
 * `.strict()` on every section: unknown / renamed frontend keys are rejected, never silently
 * stored — that's what keeps storage independent of the frontend's section layout.
 */

// A stored-file ref — the element of every document array. Points at an already-uploaded object.
export const vendorFileRefSchema = z
  .object({
    documentId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(255).optional(),
    fileKey: z.string().trim().min(1).optional(),
  })
  .strict();
const fileArray = z.array(vendorFileRefSchema).max(20).default([]);

export const vendorContactSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    designation: z.string().trim().max(200).optional(),
    email: z.string().trim().toLowerCase().email().optional(),
    phone: z.string().trim().max(30).optional(),
    whatsapp: z.string().trim().max(30).optional(),
    preferredCommMode: z.string().trim().max(50).optional(),
    isPrimary: z.boolean().optional(),
  })
  .strict();

export const vendorBasicDetailsSchema = z
  .object({
    modeOfBusiness: z.array(z.string().trim().min(1)).max(10).default([]),
    msme: z.boolean().nullish(),
    msmeRegistrationNumber: z.string().trim().max(100).nullish(),
    yearOfEstablishment: z.number().int().min(1800).max(2100).nullish(),
    numberOfEmployees: z.number().int().min(0).nullish(),
    website: z.string().trim().url().nullish(),
    companyProfileLink: z.string().trim().url().nullish(),
    vendorOfferings: z.string().trim().max(5000).nullish(),
    aboutVendor: z.string().trim().max(5000).nullish(),
    focusIndustries: z.array(z.string().trim().min(1)).max(50).default([]),
    focusProducts: z.array(z.string().trim().min(1)).max(50).default([]),
    catalogUrl: z.string().trim().url().nullish(),
  })
  .strict();

export const vendorCommercialTermsSchema = z
  .object({
    leadTime: z.string().trim().max(100).nullish(),
    supplierBillingCurrency: z.string().trim().max(10).nullish(),
    supplierQuotingCurrency: z.string().trim().max(10).nullish(),
    incoTerms: z.string().trim().max(50).nullish(),
    paymentAdvancePct: z.number().min(0).max(100).nullish(),
    paymentAfterDeliveryPct: z.number().min(0).max(100).nullish(),
    warrantyPolicy: z.string().trim().max(5000).nullish(),
  })
  .strict();

export const vendorComplianceSchema = z
  .object({
    cinNumber: z.string().trim().max(50).nullish(),
    gstNumber: z.string().trim().max(50).nullish(),
    ownershipType: z.string().trim().max(100).nullish(),
    iecCode: z.string().trim().max(50).nullish(),
    ndaStatus: z.string().trim().max(50).nullish(),
  })
  .strict();

export const vendorDocumentsSchema = z
  .object({
    addressProofs: fileArray,
    tradeLicenseProofs: fileArray,
    insuranceCertificateProofs: fileArray,
    gstDetailsFormDocs: fileArray,
    chequeDocs: fileArray,
    bankVerificationLetterDocs: fileArray,
    gstVatRegistrationCertificateDocs: fileArray,
    companyIncorporationCertificateDocs: fileArray,
    msmeCertificateDocs: fileArray,
    otherDocs: fileArray,
  })
  .strict();

export const vendorNotesSchema = z
  .object({
    remarks: z.string().trim().max(5000).nullish(),
    vendorNotes: z.string().trim().max(5000).nullish(),
  })
  .strict();

// Compile-time guard: a Zod section and its DB interface can't drift (no runtime cost).
type _b =
  z.infer<typeof vendorBasicDetailsSchema> extends VendorBasicDetails ? true : never;
type _c = z.infer<typeof vendorContactSchema> extends VendorContactJson ? true : never;
type _t =
  z.infer<typeof vendorCommercialTermsSchema> extends VendorCommercialTerms
    ? true
    : never;
type _l = z.infer<typeof vendorComplianceSchema> extends VendorCompliance ? true : never;
type _d = z.infer<typeof vendorDocumentsSchema> extends VendorDocuments ? true : never;
type _n = z.infer<typeof vendorNotesSchema> extends VendorNotes ? true : never;
// Reference the guards so noUnusedLocals stays happy.
export type _SectionGuards = [_b, _c, _t, _l, _d, _n];

/** Normalize a service category so casing / spacing variants collapse to one stored value —
 *  keeps the unique key and the "find vendors who do X" filter from fragmenting. */
export const normalizeCategory = (s: string): string =>
  s.trim().toLowerCase().replace(/\s+/g, '_');

// One offering: category is free text (normalized, no enum), details is free jsonb.
export const serviceOfferingSchema = z
  .object({
    serviceCategory: z.string().trim().min(1).max(100).transform(normalizeCategory),
    details: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

// services[]: reject duplicate categories (checked AFTER normalization).
export const servicesArraySchema = z
  .array(serviceOfferingSchema)
  .max(50)
  .superRefine((arr, ctx) => {
    const seen = new Set<string>();
    arr.forEach((s, i) => {
      if (seen.has(s.serviceCategory)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `duplicate service category: ${s.serviceCategory}`,
          path: [i, 'serviceCategory'],
        });
      }
      seen.add(s.serviceCategory);
    });
  });

// The common block = the six profile sections. Each has a default so an absent section is
// stored fully-formed (arrays present), which is what lets the response schema stay strict.
export const vendorCommonSchema = z
  .object({
    // basicDetails / documents have required arrays in their output, so their default must be a
    // fully-parsed empty (not `{}`); the others' fields are all optional so `{}` suffices.
    basicDetails: vendorBasicDetailsSchema.default(() =>
      vendorBasicDetailsSchema.parse({}),
    ),
    contacts: z.array(vendorContactSchema).max(10).default([]),
    commercialTerms: vendorCommercialTermsSchema.default({}),
    compliance: vendorComplianceSchema.default({}),
    documents: vendorDocumentsSchema.default(() => vendorDocumentsSchema.parse({})),
    notes: vendorNotesSchema.default({}),
  })
  .strict();

/**
 * Create request. `common` and each service are validated + defaulted here; `orgId`,
 * `membershipId`, `vendorVerified`, and `verifiedAt` are server-set and never accepted.
 */
export const createVendorProfileSchema = z
  .object({
    common: vendorCommonSchema.default(() => vendorCommonSchema.parse({})),
    services: servicesArraySchema.default([]),
  })
  .strict()
  .openapi('CreateVendorProfile');

export type CreateVendorProfileInput = z.infer<typeof createVendorProfileSchema>;

/**
 * Update request. Unlike create, sections are OPTIONAL with no defaults: a section present in
 * the body REPLACES that section wholesale; a section absent is left untouched (replace-per-
 * section). `services` is likewise optional — omit it to leave offerings alone; send it (even
 * `[]`) to sync the offering set to exactly that list. Identity/KYC fields are never accepted.
 */
export const updateVendorCommonSchema = z
  .object({
    basicDetails: vendorBasicDetailsSchema.optional(),
    contacts: z.array(vendorContactSchema).max(10).optional(),
    commercialTerms: vendorCommercialTermsSchema.optional(),
    compliance: vendorComplianceSchema.optional(),
    documents: vendorDocumentsSchema.optional(),
    notes: vendorNotesSchema.optional(),
  })
  .strict();

export const updateVendorProfileSchema = z
  .object({
    common: updateVendorCommonSchema.optional(),
    services: servicesArraySchema.optional(),
  })
  .strict()
  .openapi('UpdateVendorProfile');

export type UpdateVendorProfileInput = z.infer<typeof updateVendorProfileSchema>;

// --- Response ---------------------------------------------------------------

export const vendorServiceOfferingSchema = z
  .object({
    id: z.string().uuid(),
    serviceCategory: z.string(),
    details: z.record(z.string(), z.unknown()),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorServiceOffering');

export const vendorProfileSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    vendorVerified: z.boolean(),
    verifiedAt: z.string().datetime().nullable(),
    common: z.object({
      basicDetails: vendorBasicDetailsSchema,
      contacts: z.array(vendorContactSchema),
      commercialTerms: vendorCommercialTermsSchema,
      compliance: vendorComplianceSchema,
      documents: vendorDocumentsSchema,
      notes: vendorNotesSchema,
    }),
    services: z.array(vendorServiceOfferingSchema),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorProfile');

export type VendorProfileResponse = z.infer<typeof vendorProfileSchema>;
