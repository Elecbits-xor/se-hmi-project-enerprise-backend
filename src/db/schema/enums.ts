import { pgEnum } from 'drizzle-orm/pg-core';
import {
  ENRICHMENT_STATUSES,
  HSN_CODE_REASONS,
  INVITATION_STATUSES,
  OFFER_FLAGS,
  OFFER_REASONS,
  OFFER_SOURCES,
  PROJECT_TYPES,
  RELATIONSHIP_STATUSES,
  ROLES,
} from '../../shared/constants/constants.js';

/**
 * Structural enums (part of the schema, not product-managed data). Values are
 * derived from the shared constants so the DB enum and the TS types can't drift.
 */
export const roleType = pgEnum('role_type', ROLES);
export const projectType = pgEnum('project_type', PROJECT_TYPES);
export const invitationStatus = pgEnum('invitation_status', INVITATION_STATUSES);
export const relationshipStatus = pgEnum('relationship_status', RELATIONSHIP_STATUSES);
export const enrichmentStatus = pgEnum('enrichment_status', ENRICHMENT_STATUSES);
export const offerReason = pgEnum('offer_reason', OFFER_REASONS);
export const offerSource = pgEnum('offer_source', OFFER_SOURCES);
export const offerFlag = pgEnum('offer_flag', OFFER_FLAGS);
export const hsnCodeReason = pgEnum('hsn_code_reason', HSN_CODE_REASONS);
