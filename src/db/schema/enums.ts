import { pgEnum } from 'drizzle-orm/pg-core';
import { ROLES } from '../../shared/constants/constants.js';

/**
 * Structural enums (part of the schema, not product-managed data).
 * Modules and actions are deliberately NOT enums — they live in tables so they
 * can be added with an insert. See permissions.ts.
 */
export const roleType = pgEnum('role_type', ROLES);
