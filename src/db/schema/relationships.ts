import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { relationshipStatus } from './enums.js';
import { organizations } from './identity.js';
import { DEFAULT_RELATIONSHIP_STATUS } from '../../shared/constants/constants.js';

/**
 * org_relationships — a directional customer<->vendor link between two orgs.
 *
 * Direction matters: `customer_org_id` sources from `vendor_org_id`. Two orgs can
 * therefore have up to two rows (one per direction) — e.g. every org is a
 * customer of elecbits at signup, and may later add elecbits as *their* customer.
 * An org can't relate to itself, and a given (customer, vendor) pair is unique.
 */
export const orgRelationships = pgTable(
  'org_relationships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerOrgId: uuid('customer_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    status: relationshipStatus('status').notNull().default(DEFAULT_RELATIONSHIP_STATUS),
    // The customer's requested services for this vendor (the "Services Required" selection).
    // This is the relationship's own data; the org_invite only carries it transiently until
    // the relationship exists (off-platform), then copies it here. Kept so the platform can
    // verify the ask against the vendor's real capabilities at approval.
    services: jsonb('services')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('org_relationships_customer_vendor_uq').on(t.customerOrgId, t.vendorOrgId),
    check('org_relationships_no_self_link', sql`${t.customerOrgId} <> ${t.vendorOrgId}`),
    index('idx_org_rel_customer').on(t.customerOrgId),
    index('idx_org_rel_vendor').on(t.vendorOrgId),
  ],
);
