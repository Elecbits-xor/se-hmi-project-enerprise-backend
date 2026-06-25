import { pgEnum } from 'drizzle-orm/pg-core';

/**
 * Structural enums (part of the schema, not product-managed data).
 * Modules and actions are deliberately NOT enums — they live in tables so they
 * can be added with an insert. See permissions.ts.
 */
export const portalType = pgEnum('portal_type', ['customer', 'vendor', 'platform']);
export const roleType = pgEnum('role_type', ['member', 'admin', 'super_admin']);
export const membershipStatus = pgEnum('membership_status', [
  'active',
  'invited',
  'suspended',
]);
export const overrideEffect = pgEnum('override_effect', ['grant', 'revoke']);
export const relationshipStatus = pgEnum('relationship_status', [
  'pending',
  'active',
  'rejected',
  'removed',
]);
