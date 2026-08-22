import type {
  VendorProfileRow,
  VendorServiceOfferingRow,
} from '../../db/schema/vendor.js';
import type { VendorServiceCategory } from '../../shared/constants/constants.js';
import type { VendorProfileResponse } from './vendor-profile.schema.js';

/**
 * Pure row -> response mapper for the vendor profile. The section columns are already the
 * section shapes (Zod-validated on write), so they pass straight through; the offerings are
 * keyed back into an object by category, the shape the request uses. Return type is the
 * `z.infer<>` DTO, so a schema change fails to compile here until the mapper is updated.
 */
export const toVendorProfile = (input: {
  profile: VendorProfileRow;
  orgName: string;
  offerings: VendorServiceOfferingRow[];
}): VendorProfileResponse => {
  const { profile, orgName, offerings } = input;

  const services: VendorProfileResponse['services'] = {};
  for (const o of offerings) {
    services[o.serviceCategory as VendorServiceCategory] = {
      id: o.id,
      details: o.details as Record<string, unknown>,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
    };
  }

  return {
    id: profile.id,
    orgId: profile.orgId,
    orgName,
    vendorVerified: profile.vendorVerified,
    verifiedAt: profile.verifiedAt ? profile.verifiedAt.toISOString() : null,
    common: {
      basicDetails: profile.basicDetails,
      contacts: profile.contacts,
      commercialTerms: profile.commercialTerms,
      compliance: profile.compliance,
      bankDetails: profile.bankDetails,
      documents: profile.documents,
      notes: profile.notes,
    },
    services,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  };
};
