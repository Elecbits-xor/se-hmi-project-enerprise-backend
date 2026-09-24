import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { vendorVerificationStage } from './enums.js';
import { memberships, organizations } from './identity.js';

/**
 * Vendor profile & per-service capability tables.
 *
 * Two tables only: `vendor_profiles` (the vendor "master" — one per org's vendor face) and
 * `vendor_service_offerings` (one row per service the vendor offers, carrying that service's
 * details as jsonb). Everything else is reused, not duplicated: the registered address + tax
 * identity live on `billing_profiles`, shipping/other addresses on `addresses`, and uploaded
 * papers on `documents`.
 *
 * On `vendor_profiles`, only keys / the KYC gate / audit fields are real columns. Everything
 * descriptive is grouped into backend-owned jsonb SECTIONS (basicDetails, commercialTerms,
 * compliance, contacts, bankDetails, documents, notes), each validated by its Zod schema at the boundary.
 * The frontend can rearrange its UI sections freely — the section keys here are the contract,
 * and adding a field to a section is a Zod change, never a migration. Promote a field to a real
 * column only when the backend needs to filter/sort on it.
 */

/** Element of every document array — a stored-file ref (points at an already-uploaded object;
 *  the bytes live in S3 / the documents table). Zod validates the shape at the boundary. */
export type VendorFileRef = {
  documentId?: string;
  name?: string;
  fileKey?: string;
};

/** One contact person (jsonb element on vendor_profiles.contacts). Zod validates the shape. */
export type VendorContactJson = {
  name?: string;
  designation?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
  preferredCommMode?: string;
  isPrimary?: boolean;
};

export interface VendorBasicDetails {
  modeOfBusiness: string[]; // manufacturer | distributor | trader | service_provider (multi)
  msme?: boolean | null;
  msmeRegistrationNumber?: string | null; // Udyam/MSME reg no. when msme = true
  yearOfEstablishment?: number | null;
  numberOfEmployees?: number | null;
  website?: string | null;
  companyProfileLink?: string | null;
  vendorOfferings?: string | null;
  aboutVendor?: string | null;
  focusIndustries: string[];
  focusProducts: string[];
  catalogUrl?: string | null; // product catalog / line card link
  // How the vendor prefers to be reached, at company level. Each contact carries its own
  // single `preferredCommMode` — this is the org-wide answer, so it's a list.
  preferredCommModes: string[];
}

export interface VendorCommercialTerms {
  leadTime?: string | null;
  supplierBillingCurrency?: string | null;
  supplierQuotingCurrency?: string | null;
  incoTerms?: string | null;
  paymentAdvancePct?: number | null;
  paymentAfterDeliveryPct?: number | null;
  warrantyPolicy?: string | null;
  quotationTurnaroundTime?: number | null; // hours to return a quote
}

export interface VendorCompliance {
  cinNumber?: string | null;
  gstNumber?: string | null; // GSTIN / TIN, whichever the country uses
  panNumber?: string | null;
  nameAsPerPan?: string | null;
  ownershipType?: string | null; // Pvt Ltd | LLP | Proprietorship | …
  tdsApplicable?: boolean | null;
  iecCode?: string | null;
  ndaStatus?: string | null;
  ndaSignedDate?: string | null; // YYYY-MM-DD
  ndaExpiryDate?: string | null; // YYYY-MM-DD
}

/**
 * Bank / remittance details (jsonb on vendor_profiles). Field names come from the vendor
 * onboarding form as-is. Every field is optional, so an empty `{}` is a valid section.
 *
 * The whole profile resource is owner-only, so this section needs no special read handling —
 * it is no more restricted than the tax numbers and signed NDAs stored beside it.
 */
export interface VendorBankDetails {
  bankAccountRegion?: string | null; // Domestic | International
  bankName?: string | null;
  branchName?: string | null;
  accountNumber?: string | null;
  ifscCode?: string | null;
  beneficiaryName?: string | null;
  bankCountry?: string | null;
  swiftBicCode?: string | null;
  ibanRoutingCode?: string | null;
  beneficiaryAddress?: string | null;
  paymentCurrency?: string | null;
  taxResidencyOverseasSupplierType?: string | null;
  bankContactPerson?: string | null;
  bankEmailPhone?: string | null;
}

export interface VendorDocuments {
  addressProofs: VendorFileRef[];
  tradeLicenseProofs: VendorFileRef[];
  insuranceCertificateProofs: VendorFileRef[];
  gstDetailsFormDocs: VendorFileRef[];
  chequeDocs: VendorFileRef[];
  bankVerificationLetterDocs: VendorFileRef[];
  gstVatRegistrationCertificateDocs: VendorFileRef[];
  companyIncorporationCertificateDocs: VendorFileRef[];
  msmeCertificateDocs: VendorFileRef[];
  panCardDocs: VendorFileRef[];
  cancelledChequeDocs: VendorFileRef[];
  companyPanTaxRegistrationDocs: VendorFileRef[];
  factoryLicenseDocs: VendorFileRef[];
  ndaDocs: VendorFileRef[];
  // Plain URLs, not uploads — a shared drive folder, a public certificate page. Nothing is
  // stored on our side for these, so they are strings rather than file refs.
  keyDocumentsLinks: string[];
  otherDocs: VendorFileRef[];
}

export interface VendorNotes {
  remarks?: string | null; // internal remarks
  vendorNotes?: string | null;
}

export const vendorProfiles = pgTable(
  'vendor_profiles',
  {
    // --- Real columns: keys / KYC gate / audit only ---
    id: uuid('id').primaryKey().defaultRandom(),
    // One profile per org (its vendor face). Unique, so a second one can't be created.
    orgId: uuid('org_id')
      .notNull()
      .unique()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // The vendor membership behind this profile (who owns/maintains it). Null-safe on member
    // removal so the profile survives.
    membershipId: uuid('membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    // KYC: false until the platform approves the vendor. The vendor onboarding gate and the
    // customer-facing projection read this — `kycVerified` in /me is this flag.
    vendorVerified: boolean('vendor_verified').notNull().default(false),
    // Where the profile stands in the platform review. `vendorVerified` is derived from it
    // (true exactly when this is `verified`) and written alongside it in the same update, so the
    // gate readers above keep working off the boolean.
    verificationStage: vendorVerificationStage('verification_stage')
      .notNull()
      .default('not_submitted'),
    // The platform's reason for the latest rejection, shown to the vendor so they know what to
    // fix. Kept through a resubmission so the reviewer can see what they asked for; cleared on
    // verify.
    platformRemark: text('platform_remark'),

    // --- Sections (backend-owned jsonb; frontend layout can change without a migration) ---
    basicDetails: jsonb('basic_details')
      .$type<VendorBasicDetails>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    contacts: jsonb('contacts')
      .$type<VendorContactJson[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    commercialTerms: jsonb('commercial_terms')
      .$type<VendorCommercialTerms>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    compliance: jsonb('compliance')
      .$type<VendorCompliance>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    documents: jsonb('documents')
      .$type<VendorDocuments>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // Owner-only on read (see VendorBankDetails). Stored beside the other sections rather
    // than in its own table: it is profile data like the rest, and splitting it would buy
    // nothing while the whole row is already fetched together.
    bankDetails: jsonb('bank_details')
      .$type<VendorBankDetails>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    notes: jsonb('notes')
      .$type<VendorNotes>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    // --- Verification: who verified and when (both null unless the stage is `verified`) ---
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    verifiedByMembershipId: uuid('verified_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Platform review queue filters by verified/unverified, so index the flag.
    index('idx_vendor_profiles_verified').on(t.vendorVerified),
    // The review queue's stage tabs filter on this.
    index('idx_vendor_profiles_verification_stage').on(t.verificationStage),
  ],
);

export const vendorServiceOfferings = pgTable(
  'vendor_service_offerings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    vendorProfileId: uuid('vendor_profile_id')
      .notNull()
      .references(() => vendorProfiles.id, { onDelete: 'cascade' }),
    // The service category — free text (no enum), normalized (trim + lowercase) at the boundary
    // so casing variants don't fragment the unique key or the "find vendors who do X" filter.
    serviceCategory: text('service_category').notNull(),
    // Soft-delete flag: an update marks removed services 'inactive' instead of deleting the row,
    // so re-selecting a category reactivates the SAME row (id / createdAt / details preserved).
    // Every read filters `offeringStatus = 'active'`.
    offeringStatus: text('offering_status').notNull().default('active'), // active | inactive
    // All service-specific capability fields for this category, stored EXACTLY as sent — the
    // boundary validates the category key against VENDOR_SERVICE_CATEGORIES but not the
    // contents, which differ wildly per service and are still settling. Nothing here is
    // typed, required, or checked; treat reads as untrusted.
    details: jsonb('details')
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A vendor has at most one row per service (active or inactive) — the upsert key.
    unique('uq_vendor_offering_profile_category').on(
      t.vendorProfileId,
      t.serviceCategory,
    ),
    // "Find vendors who do X" starts from the category.
    index('idx_vendor_offerings_category').on(t.serviceCategory),
  ],
);

export type VendorProfileRow = typeof vendorProfiles.$inferSelect;
export type VendorServiceOfferingRow = typeof vendorServiceOfferings.$inferSelect;
