import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { addressType } from './enums.js';
import { organizations } from './identity.js';

/**
 * Billing / shipping identity for an org, used by orders and invoices. Both are frozen
 * as a JSON snapshot onto the order/invoice at creation, so a later edit here never
 * rewrites an issued document.
 */

/**
 * billing_profiles — an org's tax identity AND its registered billing address (a tax
 * registration has exactly one registered address, so they live together; shipping
 * addresses, which are many, stay in `addresses`). Country-agnostic: the registration is
 * a generic `tax_id` + `tax_id_type` so India (GSTIN), the EU (VAT), the US (EIN/TIN),
 * etc. all fit without schema changes. Frozen as a snapshot onto the order/invoice.
 */
export const billingProfiles = pgTable(
  'billing_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    legalName: text('legal_name').notNull(), // registered legal name, as printed on the invoice
    tradeName: text('trade_name'), // business/brand name it operates under, if different
    // The org's tax registration number, whatever the country's scheme (e.g. GSTIN in
    // India, VAT number in the EU, EIN/TIN in the US). Null = unregistered / B2C.
    taxId: text('tax_id'),
    // Which scheme `tax_id` is, so it renders/validates correctly per country. Free text,
    // e.g. 'gstin' | 'vat' | 'ein' | 'tin' — a new country is a new value, no migration.
    taxIdType: text('tax_id_type'),

    // Registered billing address. `state_code` is the tax place-of-supply (e.g. India
    // CGST+SGST vs IGST); `country` is ISO 3166-1 alpha-2 ('IN' | 'US' | 'DE'…).
    line1: text('line1'),
    line2: text('line2'),
    city: text('city'),
    state: text('state'),
    stateCode: text('state_code'),
    postalCode: text('postal_code'),
    country: char('country', { length: 2 }), // ISO 3166-1 alpha-2

    // Billing contact for this org (where invoices / payment comms go), not a person.
    email: text('email'),
    phone: text('phone'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_billing_profiles_org').on(t.orgId),
    // At most one default billing profile per org.
    uniqueIndex('uq_billing_profiles_default')
      .on(t.orgId)
      .where(sql`is_default`),
  ],
);

/**
 * addresses — reusable NON-billing addresses (shipping today; e.g. vendor later). The
 * registered billing address lives on `billing_profiles`. Shared, must-query fields are
 * columns (`postal_code` for shipping); anything type-specific / variable lives in
 * `details` jsonb, validated per type by Zod. A new kind is a new `type` value + schema.
 */
export const addresses = pgTable(
  'addresses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    type: addressType('type').notNull(),
    label: text('label'), // user's name for it, to tell several apart — "HQ", "Warehouse 2"
    companyName: text('company_name'), // recipient company printed on the shipping label
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city'),
    state: text('state'),
    stateCode: text('state_code'), // destination state (logistics / e-way bill), NOT place of supply
    postalCode: text('postal_code'),
    country: char('country', { length: 2 }), // ISO 3166-1 alpha-2
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    details: jsonb('details'), // type-specific extras (validated by Zod per type)
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_addresses_org_type').on(t.orgId, t.type),
    // At most one default address per (org, type) — e.g. one default shipping address.
    uniqueIndex('uq_addresses_default')
      .on(t.orgId, t.type)
      .where(sql`is_default`),
    // Exactly-one-per-org for the registered (legal) address — unlike shipping (many),
    // an org has a single registered office. Independent of is_default (a lone row needs
    // no "which is default" flag); a second insert of type='registered' violates this.
    // Predicate compares type::text, NOT the enum literal 'registered': the value is added
    // in the prior migration, and Drizzle runs all pending migrations in ONE transaction —
    // referencing a just-added enum value in the same tx is rejected by Postgres, but a
    // text comparison never "uses" the enum value, so it applies cleanly.
    uniqueIndex('uq_addresses_registered')
      .on(t.orgId)
      .where(sql`(type::text) = 'registered'`),
  ],
);

export type BillingProfileRow = typeof billingProfiles.$inferSelect;
export type AddressRow = typeof addresses.$inferSelect;
