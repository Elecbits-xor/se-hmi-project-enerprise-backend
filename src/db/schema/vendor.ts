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
 * compliance, contacts, documents, notes), each validated by its Zod schema at the boundary.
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
  name: string;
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
}

export interface VendorCommercialTerms {
  leadTime?: string | null;
  supplierBillingCurrency?: string | null;
  supplierQuotingCurrency?: string | null;
  incoTerms?: string | null;
  paymentAdvancePct?: number | null;
  paymentAfterDeliveryPct?: number | null;
  warrantyPolicy?: string | null;
}

export interface VendorCompliance {
  cinNumber?: string | null;
  gstNumber?: string | null;
  ownershipType?: string | null; // Pvt Ltd | LLP | Proprietorship | …
  iecCode?: string | null;
  ndaStatus?: string | null;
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
    notes: jsonb('notes')
      .$type<VendorNotes>()
      .notNull()
      .default(sql`'{}'::jsonb`),

    // --- Verification: who approved and when (both null while unverified) ---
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
    // All service-specific capability fields for this category, validated by that category's
    // Zod schema at the boundary. Adding a field is a Zod change, never a migration.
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
