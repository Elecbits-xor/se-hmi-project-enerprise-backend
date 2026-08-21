import type {
  VendorProfileRow,
  VendorServiceOfferingRow,
} from '../../db/schema/vendor.js';
import type { VendorProfileResponse } from './vendor-profile.schema.js';

/**
 * Pure row -> response mapper for the vendor profile. The section columns are already the
 * section shapes (Zod-validated on write), so they pass straight through; the offerings are
 * flattened to `{ id, serviceCategory, details, ... }`. Return type is the `z.infer<>` DTO, so
 * a schema change fails to compile here until the mapper is updated.
 */
export const toVendorProfile = (
  profile: VendorProfileRow,
  offerings: VendorServiceOfferingRow[],
): VendorProfileResponse => ({
  id: profile.id,
  orgId: profile.orgId,
  vendorVerified: profile.vendorVerified,
  verifiedAt: profile.verifiedAt ? profile.verifiedAt.toISOString() : null,
  common: {
    basicDetails: profile.basicDetails,
    contacts: profile.contacts,
    commercialTerms: profile.commercialTerms,
    compliance: profile.compliance,
    documents: profile.documents,
    notes: profile.notes,
  },
  services: offerings.map((o) => ({
    id: o.id,
    serviceCategory: o.serviceCategory,
    details: o.details as Record<string, unknown>,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  })),
  createdAt: profile.createdAt.toISOString(),
  updatedAt: profile.updatedAt.toISOString(),
});
