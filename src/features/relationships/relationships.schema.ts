import { z } from '../../shared/zod.js';
import {
  LISTABLE_RELATIONSHIP_STATUSES,
  ORG_INVITE_ROLES,
  ORG_INVITE_STATUSES,
  RELATIONSHIP_STATUSES,
} from '../../shared/constants/constants.js';

/**
 * Request + response schemas for the relationships routes (Zod). Today: the customer's
 * view of its vendors (a page of org_relationships where the caller is the customer,
 * joined to the vendor org). Both request and response are Zod so the docs and TS types
 * can't drift.
 */

/**
 * Query for the customer's vendor list. `search` is a case-insensitive substring over the
 * vendor org's name/slug; `status` narrows to one lifecycle state. The filter uses
 * LISTABLE_RELATIONSHIP_STATUSES (no 'removed'), so 'removed' is excluded at the TYPE level
 * too — removed vendors are soft-deleted and never listed, and the repo excludes them by
 * default. `limit`/`offset` arrive as strings, so they're coerced and bounded so a caller
 * can't ask for everything at once.
 */
export const listVendorsQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(LISTABLE_RELATIONSHIP_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListVendorsQuery = z.infer<typeof listVendorsQuerySchema>;

/** One vendor as the customer sees it: the relationship's state plus the vendor org. */
export const vendorRelationshipSchema = z
  .object({
    relationshipId: z.string().uuid(),
    status: z.enum(RELATIONSHIP_STATUSES),
    vendor: z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
    }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('VendorRelationship');

export type VendorRelationship = z.infer<typeof vendorRelationshipSchema>;

/** A page of the customer's vendors plus the paging envelope (same shape as the org list). */
export const vendorListSchema = z
  .object({
    vendors: z.array(vendorRelationshipSchema),
    pagination: z.object({
      total: z.number().int(), // total matching the filter, across all pages
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('VendorList');

export type VendorList = z.infer<typeof vendorListSchema>;

// --- Add vendor -------------------------------------------------------------

/**
 * Add-vendor request. The vendor is identified by EMAIL, never a customer-typed org name.
 * `services` is the requested-services selection (free strings for now). `vendorOrgId`
 * disambiguates when the email belongs to several vendor orgs — the client sends it after
 * the 409 candidates response.
 */
export const addVendorSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    services: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    vendorOrgId: z.string().uuid().optional(),
  })
  .strict();

export type AddVendorInput = z.infer<typeof addVendorSchema>;

/** A vendor org the email belongs to, offered when the match is ambiguous (>1). */
export const vendorCandidateSchema = z
  .object({
    orgId: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
  })
  .openapi('VendorCandidate');

export type VendorCandidate = z.infer<typeof vendorCandidateSchema>;

/** The onboarding invite sent to an off-platform vendor. */
export const orgInviteSummarySchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    status: z.enum(ORG_INVITE_STATUSES),
    expiresAt: z.string().datetime(),
  })
  .openapi('OrgInviteSummary');

export type OrgInviteSummary = z.infer<typeof orgInviteSummarySchema>;

/**
 * The three outcomes of adding a vendor, discriminated by `outcome`:
 *  - `linked`    : an existing vendor org was linked (a pending relationship) — 201.
 *  - `invited`   : the vendor isn't on the platform, so an onboarding invite was sent — 201.
 *  - `ambiguous` : the email is in several vendor orgs; pick one and resend with vendorOrgId — 409.
 */
export const addVendorResultSchema = z
  .discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('linked'), relationship: vendorRelationshipSchema }),
    z.object({ outcome: z.literal('invited'), invite: orgInviteSummarySchema }),
    z.object({
      outcome: z.literal('ambiguous'),
      candidates: z.array(vendorCandidateSchema),
    }),
  ])
  .openapi('AddVendorResult');

export type AddVendorResult = z.infer<typeof addVendorResultSchema>;

// --- Sent vendor invites ----------------------------------------------------

/**
 * Create a vendor invite (Plan B). The vendor is identified by EMAIL only — we do NOT resolve
 * the invitee's orgs at invite time; the invitee picks their own org when accepting. `services`
 * is the requested-services ask carried on the invite. Direction (`invitee_role = 'vendor'`) is
 * fixed by the customer tree, so it's never in the body. This is the create half of
 * `/vendor-invites`; it replaces the old `POST /vendors` add-vendor once that's retired.
 */
export const createVendorInviteSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    services: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  })
  .strict()
  .openapi('CreateVendorInvite');

export type CreateVendorInviteInput = z.infer<typeof createVendorInviteSchema>;

/** Query for the customer's sent vendor invites: `search` over email, optional status, paged. */
export const listSentInvitesQuerySchema = z.object({
  search: z.string().trim().optional(),
  status: z.enum(ORG_INVITE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListSentInvitesQuery = z.infer<typeof listSentInvitesQuerySchema>;

/** A vendor onboarding invite the customer has sent (off-platform vendors not yet linked). */
export const sentVendorInviteSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    services: z.array(z.string()),
    status: z.enum(ORG_INVITE_STATUSES),
    createdAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    acceptedAt: z.string().datetime().nullable(),
  })
  .openapi('SentVendorInvite');

export type SentVendorInvite = z.infer<typeof sentVendorInviteSchema>;

/** A page of sent invites plus the paging envelope. */
export const sentVendorInviteListSchema = z
  .object({
    invites: z.array(sentVendorInviteSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('SentVendorInviteList');

export type SentVendorInviteList = z.infer<typeof sentVendorInviteListSchema>;

// --- Onboarding an org_invite (the invited vendor's side) -------------------

/**
 * Public preview of an onboarding invite, shown when the invitee opens the emailed link.
 * `userExists` tells the client to signup (new) vs log in + accept (existing account);
 * `usable` = pending AND not expired. Reveals who invited them and the requested services.
 */
export const orgInvitePreviewSchema = z
  .object({
    inviterOrgId: z.string().uuid(),
    inviterOrgName: z.string(),
    inviterName: z.string().nullable(), // the person who sent it; null if their membership is gone
    email: z.string().email(),
    inviteeRole: z.enum(ORG_INVITE_ROLES), // 'vendor' today
    services: z.array(z.string()),
    status: z.enum(ORG_INVITE_STATUSES),
    expiresAt: z.string().datetime(),
    expired: z.boolean(),
    usable: z.boolean(), // pending AND not expired
    userExists: z.boolean(), // client shows signup vs login+accept
  })
  .openapi('OrgInvitePreview');

export type OrgInvitePreview = z.infer<typeof orgInvitePreviewSchema>;

/**
 * Result of onboarding signup. The request body reuses auth's `signupSchema` (email must match
 * the invite), since onboarding IS a signup — it creates the vendor org + owner, consumes the
 * invite, and creates the relationship. The invitee then verifies via the normal
 * `/vendor/auth/confirm`, so there's no separate confirm here.
 */
export const onboardingSignupResultSchema = z
  .object({
    email: z.string().email(),
    orgId: z.string().uuid(), // the new vendor org
    relationshipId: z.string().uuid(), // the pending_approval link to the inviting customer
    codeSent: z.boolean(),
  })
  .openapi('OnboardingSignupResult');

export type OnboardingSignupResult = z.infer<typeof onboardingSignupResultSchema>;
