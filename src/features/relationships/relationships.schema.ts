import { z } from '../../shared/zod.js';
import { RELATIONSHIP_STATUSES } from '../../shared/constants/constants.js';

/**
 * Request + response schemas for the relationships routes (Zod) — the `org_relationships`
 * resource itself: each face's view of its partners (a customer's vendors, a vendor's
 * customers) and the removal of a link. Forming a link is not here; it happens when a partner
 * invite is accepted (features/org-invites).
 * Both request and response are Zod so the docs and TS types can't drift.
 */

/**
 * Query for a partner list — the customer's vendors or the vendor's customers; one shape
 * serves both, since only the side being read differs. `search` is a case-insensitive
 * substring over the partner org's name, slug, or id. `limit`/`offset` arrive as strings, so they're
 * coerced and bounded so a caller can't ask for everything at once.
 *
 * Omit `status` to keep the old list: live links only. `removed` is the ended ones, `all` is
 * both. `projects` applies to a customer list only — whether that customer has shared any
 * project with the caller. A vendor list ignores it.
 */
export const listPartnersQuerySchema = z.object({
  search: z.string().trim().optional().openapi({
    description:
      'Case-insensitive substring of the partner organization name, slug, or id. A pasted id or a prefix of it matches.',
  }),
  status: z.enum(['active', 'removed', 'all']).optional().openapi({
    description: 'Omit or active for live links. removed for ended links. all for both.',
  }),
  projects: z.enum(['with', 'without']).optional().openapi({
    description:
      'Whether any project has been shared between the two for quoting. On a customer list, by that customer; on a vendor list, with that vendor. with = at least one, without = none. Omit for either.',
  }),
  sort: z.enum(['asc', 'desc']).default('desc').openapi({
    description:
      'By when the link was made. desc (default) = newest first, asc = oldest first.',
  }),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type ListPartnersQuery = z.infer<typeof listPartnersQuerySchema>;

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
    // On the list only; a single-row response (remove) has no count to give.
    projectCount: z.number().int().optional().openapi({
      description:
        'Projects the caller owns and has shared with this vendor for quoting.',
    }),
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

/** One customer as the vendor sees it: the same link, read from the other end. Its own shape
 *  rather than a shared "partner" one, so each face's response names what it is holding. */
export const customerRelationshipSchema = z
  .object({
    relationshipId: z.string().uuid(),
    status: z.enum(RELATIONSHIP_STATUSES),
    customer: z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
    }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    projectCount: z.number().int().openapi({
      description:
        'Projects this customer owns and has shared with the caller for quoting.',
    }),
  })
  .openapi('CustomerRelationship');

export type CustomerRelationship = z.infer<typeof customerRelationshipSchema>;

// --- Vendor detail (customer's view of one vendor) --------------------------

/** The public slice of a vendor's `basicDetails` a customer may see — company blurb + focus,
 *  not commercial/compliance internals. Every field is nullable/defaulted since the stored
 *  section can be partial. */
export const vendorPublicBasicDetailsSchema = z.object({
  website: z.string().nullable(),
  catalogUrl: z.string().nullable(),
  aboutVendor: z.string().nullable(),
  focusProducts: z.array(z.string()),
  modeOfBusiness: z.array(z.string()),
  focusIndustries: z.array(z.string()),
  vendorOfferings: z.string().nullable(),
  companyProfileLink: z.string().nullable(),
  preferredCommModes: z.array(z.string()),
  yearOfEstablishment: z.number().nullable(),
});

/** One compliance certificate as the customer sees it: the document's name and whether it's
 *  verified (true iff the vendor is KYC-verified). The underlying files are NOT exposed. */
export const vendorCertificateSchema = z.object({
  name: z.string(), // e.g. 'PAN Card', 'GST Details'
  verified: z.boolean(),
});

/** A customer's detail view of ONE of its vendors — a trimmed, safe projection: company basics,
 *  the services it offers, KYC + relationship state, and per-certificate verified status. */
export const vendorDetailSchema = z
  .object({
    vendor: z.object({
      id: z.string().uuid(),
      name: z.string(),
      slug: z.string(),
    }),
    kycVerified: z.boolean(), // the vendor's platform KYC (vendor_profiles.vendor_verified)
    relationshipActive: z.boolean(), // is the caller's link to this vendor currently active
    // The link itself. A detail only exists when a link does, so these are always present.
    // `connectedAt` is when the partnership was first formed, not when the vendor joined.
    relationshipId: z.string().uuid(),
    connectedAt: z.string().datetime(),
    relationshipUpdatedAt: z.string().datetime(),
    basicDetails: vendorPublicBasicDetailsSchema,
    services: z.array(z.string()), // the vendor's active service categories
    certificates: z.array(vendorCertificateSchema),
  })
  .openapi('VendorDetail');

export type VendorDetail = z.infer<typeof vendorDetailSchema>;

/** A page of the vendor's customers plus the paging envelope. */
export const customerListSchema = z
  .object({
    customers: z.array(customerRelationshipSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('CustomerList');

export type CustomerList = z.infer<typeof customerListSchema>;
