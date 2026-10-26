import {
  CURRENCIES,
  SHIPMENT_STATUSES,
  SHIPMENT_TRACKING_STATUSES,
  VENDOR_PLATFORM_REMARK_MAX_LENGTH,
  VENDOR_SERVICE_CATEGORIES,
  VENDOR_VERIFICATION_STAGES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { orderSummarySchema } from '../orders/orders.schema.js';
import { poPiListItemSchema } from '../po-pi/po-pi.schema.js';
import { rfqInboxItemSchema } from '../rfq/rfq.schema.js';

/**
 * Request + response schemas for the vendor profile (Zod). One `vendor_profiles` row holds the
 * common data grouped into sections; the services a vendor offers are separate
 * `vendor_service_offerings` rows. Both request and response are Zod so the docs and TS types
 * can't drift. The contract is written up for the frontend in docs/16.
 *
 * `.strict()` on every section: unknown / renamed frontend keys are rejected, never silently
 * stored — that's what keeps storage independent of the frontend's section layout.
 *
 * Note what is NOT accepted: an empty string is not a "not filled in" value. `website: ''`
 * fails the URL check and rejects the whole request; absent fields are sent as `null` or
 * omitted. That's deliberate — coercing `''` to null here would quietly accept a form bug.
 */

// A stored-file ref — the element of every document array. Points at an object we hold
// (`documentId` / `fileKey`); a link the vendor merely cites is not a file and is not stored
// here. Every field optional: a half-filled ref is meaningful while the vendor is still
// gathering papers.
export const vendorFileRefSchema = z
  .object({
    documentId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(255).optional(),
    fileKey: z.string().trim().min(1).optional(),
  })
  .strict();
const fileArray = z.array(vendorFileRefSchema).max(20).default([]);

// Plain URLs the vendor points us at, not uploads — nothing is stored on our side, so these
// are strings. Validated as URLs, since the field exists to be clicked.
const linkArray = z.array(z.string().trim().url()).max(20).default([]);

// A calendar date the vendor types in, not a timestamp — stored as the string it arrived as.
const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date as YYYY-MM-DD');

// Every field optional, `name` included: contacts are captured while the vendor is still
// collecting details, so a half-filled row has to survive a save.
export const vendorContactSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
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
    // Company-level, plural — each contact has its own singular `preferredCommMode`.
    preferredCommModes: z.array(z.string().trim().min(1)).max(10).default([]),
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
    quotationTurnaroundTime: z.number().int().min(0).nullish(),
  })
  .strict();

export const vendorComplianceSchema = z
  .object({
    cinNumber: z.string().trim().max(50).nullish(),
    gstNumber: z.string().trim().max(50).nullish(),
    panNumber: z.string().trim().max(50).nullish(),
    nameAsPerPan: z.string().trim().max(200).nullish(),
    ownershipType: z.string().trim().max(100).nullish(),
    tdsApplicable: z.boolean().nullish(),
    iecCode: z.string().trim().max(50).nullish(),
    ndaStatus: z.string().trim().max(50).nullish(),
    ndaSignedDate: isoDate.nullish(),
    ndaExpiryDate: isoDate.nullish(),
  })
  .strict();

/**
 * Bank / remittance details. Field names are the vendor onboarding form's, unchanged.
 *
 * No special read handling: the whole profile resource is owner-only, so this section is no
 * more restricted than the tax numbers and signed NDAs sitting beside it.
 */
export const vendorBankDetailsSchema = z
  .object({
    bankAccountRegion: z.string().trim().max(50).nullish(),
    bankName: z.string().trim().max(200).nullish(),
    branchName: z.string().trim().max(200).nullish(),
    accountNumber: z.string().trim().max(50).nullish(),
    ifscCode: z.string().trim().max(20).nullish(),
    beneficiaryName: z.string().trim().max(200).nullish(),
    bankCountry: z.string().trim().max(100).nullish(),
    swiftBicCode: z.string().trim().max(20).nullish(),
    ibanRoutingCode: z.string().trim().max(50).nullish(),
    beneficiaryAddress: z.string().trim().max(1000).nullish(),
    paymentCurrency: z.string().trim().max(10).nullish(),
    taxResidencyOverseasSupplierType: z.string().trim().max(200).nullish(),
    bankContactPerson: z.string().trim().max(200).nullish(),
    bankEmailPhone: z.string().trim().max(200).nullish(),
  })
  .strict();

// Every uploaded paper, in one section — compliance keeps the identifiers and dates, the
// files live here, so there is a single place to look for "what has this vendor given us".
export const vendorDocumentsSchema = z
  .object({
    addressProofs: fileArray,
    tradeLicenseProofs: fileArray,
    factoryLicenseDocs: fileArray,
    insuranceCertificateProofs: fileArray,
    ndaDocs: fileArray,
    panCardDocs: fileArray,
    gstDetailsFormDocs: fileArray,
    chequeDocs: fileArray,
    cancelledChequeDocs: fileArray,
    bankVerificationLetterDocs: fileArray,
    companyPanTaxRegistrationDocs: fileArray,
    gstVatRegistrationCertificateDocs: fileArray,
    companyIncorporationCertificateDocs: fileArray,
    msmeCertificateDocs: fileArray,
    keyDocumentsLinks: linkArray,
    otherDocs: fileArray,
  })
  .strict();

export const vendorNotesSchema = z
  .object({
    remarks: z.string().trim().max(5000).nullish(),
    vendorNotes: z.string().trim().max(5000).nullish(),
  })
  .strict();

/**
 * The capability fields for one service, stored EXACTLY as sent.
 *
 * Deliberately unvalidated: the per-service field sets are large (PCB fabrication alone is
 * ~150 fields across eight sub-sections) and still moving, so pinning them in Zod now would
 * mean a schema change every time the form does. The category key IS validated — that's what
 * keeps the offering findable. Anything read out of here is untrusted.
 */
export const serviceDetailsSchema = z.record(z.string(), z.unknown());

/**
 * `services`, keyed by category — the shape the onboarding form sends. An object rather than
 * an array on purpose: a category can't be listed twice, and a service the vendor didn't pick
 * is simply absent. `partialRecord` (not `record`) because every key is optional; a plain
 * record would demand all twelve. Unknown keys are rejected.
 */
export const vendorServicesSchema = z.partialRecord(
  z.enum(VENDOR_SERVICE_CATEGORIES),
  serviceDetailsSchema,
);

export type VendorServicesInput = z.infer<typeof vendorServicesSchema>;

// The common block. Each section has a default so an absent one is stored fully-formed
// (arrays present), which is what lets the response schema stay strict.
export const vendorCommonSchema = z
  .object({
    // Sections with required arrays in their output need a fully-parsed empty default (not
    // `{}`); the others' fields are all optional, so `{}` suffices.
    basicDetails: vendorBasicDetailsSchema.default(() =>
      vendorBasicDetailsSchema.parse({}),
    ),
    contacts: z.array(vendorContactSchema).max(10).default([]),
    commercialTerms: vendorCommercialTermsSchema.default({}),
    compliance: vendorComplianceSchema.default({}),
    bankDetails: vendorBankDetailsSchema.default({}),
    documents: vendorDocumentsSchema.default(() => vendorDocumentsSchema.parse({})),
    notes: vendorNotesSchema.default({}),
  })
  .strict();

/**
 * Create request. `common` and `services` are validated + defaulted here; `orgId`,
 * `membershipId`, `vendorVerified`, and `verifiedAt` are server-set and never accepted.
 */
export const createVendorProfileSchema = z
  .object({
    common: vendorCommonSchema.default(() => vendorCommonSchema.parse({})),
    services: vendorServicesSchema.default({}),
  })
  .strict()
  .openapi('CreateVendorProfile');

export type CreateVendorProfileInput = z.infer<typeof createVendorProfileSchema>;

/**
 * Update request. Unlike create, sections are OPTIONAL with no defaults: a section present in
 * the body REPLACES that section wholesale; a section absent is left untouched (replace-per-
 * section). `services` is likewise optional — omit it to leave offerings alone; send it (even
 * `{}`) to sync the offering set to exactly those categories. Identity/KYC fields are never
 * accepted.
 */
export const updateVendorCommonSchema = z
  .object({
    basicDetails: vendorBasicDetailsSchema.optional(),
    contacts: z.array(vendorContactSchema).max(10).optional(),
    commercialTerms: vendorCommercialTermsSchema.optional(),
    compliance: vendorComplianceSchema.optional(),
    bankDetails: vendorBankDetailsSchema.optional(),
    documents: vendorDocumentsSchema.optional(),
    notes: vendorNotesSchema.optional(),
  })
  .strict();

export const updateVendorProfileSchema = z
  .object({
    common: updateVendorCommonSchema.optional(),
    services: vendorServicesSchema.optional(),
  })
  .strict()
  .openapi('UpdateVendorProfile');

export type UpdateVendorProfileInput = z.infer<typeof updateVendorProfileSchema>;

// --- Response ---------------------------------------------------------------

/** One offering as returned: its stored details plus the row's own identity and timestamps.
 *  The category isn't a field — it's the key this sits under. */
export const vendorServiceOfferingSchema = z
  .object({
    id: z.string().uuid(),
    details: serviceDetailsSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorServiceOffering');

export const vendorProfileSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    // The organization's name IS the vendor's name — there is no separate field for it, so
    // it's returned here rather than making the client fetch the org too.
    orgName: z.string(),
    // True exactly when `verificationStage` is `verified` — kept for the gates that read it.
    vendorVerified: z.boolean(),
    verificationStage: z.enum(VENDOR_VERIFICATION_STAGES),
    // The platform's reason for the latest rejection. Shown to the vendor while `rejected`;
    // still set after they resubmit, so the reviewer can see what was asked for.
    platformRemark: z.string().nullable(),
    verifiedAt: z.string().datetime().nullable(),
    verifiedByMembershipId: z.string().uuid().nullable(),
    common: z.object({
      basicDetails: vendorBasicDetailsSchema,
      contacts: z.array(vendorContactSchema),
      commercialTerms: vendorCommercialTermsSchema,
      compliance: vendorComplianceSchema,
      bankDetails: vendorBankDetailsSchema,
      documents: vendorDocumentsSchema,
      notes: vendorNotesSchema,
    }),
    services: z.partialRecord(
      z.enum(VENDOR_SERVICE_CATEGORIES),
      vendorServiceOfferingSchema,
    ),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorProfile');

export type VendorProfileResponse = z.infer<typeof vendorProfileSchema>;

/**
 * The profile as the platform reads it: the vendor's own body plus a download URL for every
 * stored file it names, keyed by `fileKey`. Staff have no other way to open a vendor's papers —
 * the refs carry no document id — and reviewing them is the point of the read. The URLs are
 * short-lived presigns, so they're minted per request and never stored.
 */
export const platformVendorProfileSchema = vendorProfileSchema
  .extend({
    fileUrls: z.record(z.string(), z.string().url()),
  })
  .openapi('PlatformVendorProfile');

export type PlatformVendorProfileResponse = z.infer<typeof platformVendorProfileSchema>;

// --- Platform review ----------------------------------------------------------

/**
 * The platform review queue's query. `stage` picks a filter tab (absent = every vendor org);
 * `search` is a substring of the org name. The per-stage counts in the response ignore `stage`
 * (they ARE the tabs) but honour `search`.
 */
export const listVendorProfilesQuerySchema = z.object({
  stage: z.enum(VENDOR_VERIFICATION_STAGES).optional(),
  search: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListVendorProfilesQuery = z.infer<typeof listVendorProfilesQuerySchema>;

/** Reject (platform). The remark is required: it is what the vendor reads to fix the profile. */
export const rejectVendorProfileSchema = z
  .object({
    remark: z.string().trim().min(1).max(VENDOR_PLATFORM_REMARK_MAX_LENGTH),
  })
  .strict()
  .openapi('RejectVendorProfile');

export type RejectVendorProfileInput = z.infer<typeof rejectVendorProfileSchema>;

/**
 * One row of the review queue: a vendor ORG, not a profile — an org that has never sent the
 * form is still listed, as `not_submitted` with no profile fields.
 */
export const vendorReviewItemSchema = z
  .object({
    orgId: z.string().uuid(),
    orgName: z.string(),
    // Null while the org has not created a profile.
    profileId: z.string().uuid().nullable(),
    verificationStage: z.enum(VENDOR_VERIFICATION_STAGES),
    vendorVerified: z.boolean(),
    platformRemark: z.string().nullable(),
    // The active service categories the vendor offers — enough to triage from the list.
    services: z.array(z.enum(VENDOR_SERVICE_CATEGORIES)),
    verifiedAt: z.string().datetime().nullable(),
    // When the profile was last saved: for a `submitted` row, when it entered the queue.
    profileUpdatedAt: z.string().datetime().nullable(),
    orgCreatedAt: z.string().datetime(),
  })
  .openapi('VendorReviewItem');

export type VendorReviewItem = z.infer<typeof vendorReviewItemSchema>;

export const vendorStageCountsSchema = z
  .object({
    all: z.number().int(),
    not_submitted: z.number().int(),
    submitted: z.number().int(),
    verified: z.number().int(),
    rejected: z.number().int(),
  })
  .openapi('VendorStageCounts');

export type VendorStageCounts = z.infer<typeof vendorStageCountsSchema>;

export const vendorReviewListSchema = z
  .object({
    vendors: z.array(vendorReviewItemSchema),
    counts: vendorStageCountsSchema,
    pagination: z.object({
      total: z.number().int(), // total matching `stage` + `search`, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('VendorReviewList');

export type VendorReviewList = z.infer<typeof vendorReviewListSchema>;

// --- Overview (the vendor home page) --------------------------------------------

/**
 * A home-page list: the newest few rows plus the total behind "View all (N)". The rows are each
 * module's own list item, so a row here renders and links exactly like the page it opens.
 */
const recentListSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ total: z.number().int(), items: z.array(item) });

/** A recent order: the OMS list row plus whether dispatch is on hold. */
export const vendorOverviewOrderSchema = orderSummarySchema
  .extend({ onHold: z.boolean() })
  .openapi('VendorOverviewOrder');

/** A recent consignment — the fields its home-page row renders, with the ids its link needs. */
export const vendorOverviewShipmentSchema = z
  .object({
    id: z.string().uuid(),
    orderId: z.string().uuid(),
    shipmentNumber: z.string(),
    orderNumber: z.string(),
    status: z.enum(SHIPMENT_STATUSES),
    trackingStatus: z.enum(SHIPMENT_TRACKING_STATUSES),
    carrier: z.string().nullable(),
    trackingNumber: z.string().nullable(),
    expectedDeliveryAt: z.string().datetime().nullable(),
  })
  .openapi('VendorOverviewShipment');

/**
 * A total that spans currencies: one entry per currency, in that currency's integer minor units.
 *
 * A single `amount` + `currency` pair cannot state this honestly. Orders are billed in the
 * currency they were quoted in, so a vendor selling to one customer in rupees and another in
 * dollars has two totals and no rate that may be used to merge them — summing them would add a
 * dollar to a rupee as though they were the same unit, and picking one currency to report in
 * would silently drop the other vendor's orders off the tile.
 *
 * Ordered by amount, largest first, so a reader gets the vendor's principal currency first
 * without the client sorting. Empty when there is nothing to report — NOT `[{ INR, 0 }]`, which
 * would assert a rupee figure the vendor may have no rupee business behind.
 */
const moneyByCurrencySchema = z
  .array(
    z.object({
      currency: z.enum(CURRENCIES),
      amount: z.number().int(), // minor units OF THIS ROW's currency (paise, cents)
    }),
  )
  .openapi('MoneyByCurrency');

export type MoneyByCurrency = z.infer<typeof moneyByCurrencySchema>;

/**
 * The vendor home page in one read. Counters and lists are scoped to the caller's org; money is
 * integer minor units, carried per currency (see `moneyByCurrencySchema`) because an order is
 * billed in the currency it was quoted in.
 *
 * `performance` covers the current calendar month (UTC). A rate is `null` when nothing happened
 * to measure (0 of 0), which is not the same claim as 0%.
 */
export const vendorOverviewSchema = z
  .object({
    vendor: z.object({
      orgName: z.string(),
      vendorVerified: z.boolean(),
      // `not_submitted` until the org has created a profile.
      verificationStage: z.enum(VENDOR_VERIFICATION_STAGES),
    }),
    stats: z.object({
      rfqs: z.object({ open: z.number().int(), needResponse: z.number().int() }),
      pos: z.object({ pending: z.number().int(), piToIssue: z.number().int() }),
      orders: z.object({
        active: z.number().int(),
        // Σ open-order value, split by currency — see `moneyByCurrencySchema`. `active` counts
        // every open order whatever it is billed in, so the count and the value answer
        // different questions and are deliberately not expected to line up one-to-one.
        activeValue: moneyByCurrencySchema,
      }),
      shipments: z.object({
        readyToDispatch: z.number().int(),
        delayed: z.number().int(),
      }),
      customers: z.object({
        active: z.number().int(),
        invitesPending: z.number().int(),
        incomingInvites: z.number().int(),
      }),
      // Null while the inventory reads are disabled (see the overview service).
      inventory: z
        .object({ items: z.number().int(), outOfStock: z.number().int() })
        .nullable(),
      locations: z.object({ plants: z.number().int(), warehouses: z.number().int() }),
    }),
    recentRfqs: recentListSchema(rfqInboxItemSchema),
    recentPos: recentListSchema(poPiListItemSchema),
    recentOrders: recentListSchema(vendorOverviewOrderSchema),
    recentShipments: recentListSchema(vendorOverviewShipmentSchema),
    performance: z.object({
      period: z.string().regex(/^\d{4}-\d{2}$/), // YYYY-MM
      quoteWinRate: z.number().nullable(), // percent, one decimal
      avgPoResponseHours: z.number().nullable(), // one decimal
      paymentsReceived: moneyByCurrencySchema,
    }),
  })
  .openapi('VendorOverview');

export type VendorOverviewResponse = z.infer<typeof vendorOverviewSchema>;
export type VendorOverviewOrder = z.infer<typeof vendorOverviewOrderSchema>;
export type VendorOverviewShipment = z.infer<typeof vendorOverviewShipmentSchema>;
