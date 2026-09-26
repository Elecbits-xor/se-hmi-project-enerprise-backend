import type {
  VendorProfileRow,
  VendorServiceOfferingRow,
} from '../../db/schema/vendor.js';
import type { VendorServiceCategory } from '../../shared/constants/constants.js';
import { toOrderSummary } from '../orders/orders.dto.js';
import type { OrderListRow } from '../orders/orders.repository.js';
import type { RecentShipmentRow } from './vendor-profile.overview.repository.js';
import type {
  VendorOverviewOrder,
  VendorOverviewShipment,
  VendorProfileResponse,
  VendorReviewItem,
} from './vendor-profile.schema.js';
import type { VendorReviewRow } from './vendor-profile.repository.js';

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
    verificationStage: profile.verificationStage,
    platformRemark: profile.platformRemark,
    verifiedAt: profile.verifiedAt ? profile.verifiedAt.toISOString() : null,
    verifiedByMembershipId: profile.verifiedByMembershipId,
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

/** Pure row -> queue item mapper. An org with no profile row reads as `not_submitted`. */
export const toVendorReviewItem = (row: VendorReviewRow): VendorReviewItem => ({
  orgId: row.orgId,
  orgName: row.orgName,
  profileId: row.profileId,
  verificationStage: row.verificationStage ?? 'not_submitted',
  vendorVerified: row.vendorVerified ?? false,
  platformRemark: row.platformRemark,
  services: row.services as VendorServiceCategory[],
  verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
  profileUpdatedAt: row.profileUpdatedAt ? row.profileUpdatedAt.toISOString() : null,
  orgCreatedAt: row.orgCreatedAt.toISOString(),
});

/**
 * Every stored-file key a profile names that belongs to its own org. Walks the whole body
 * rather than only `common.documents`, because service offerings keep their certificates in
 * `details`, which is stored as sent and has no fixed shape.
 *
 * Only keys under the org's own upload prefix (`<type>/<orgId>/…`) are returned: `fileKey` is
 * vendor-supplied, and a key pointing into another org's objects must not be presigned.
 */
export const collectOwnFileKeys = (profile: VendorProfileResponse): string[] => {
  const keys = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'fileKey' && typeof child === 'string') {
        if (child.split('/')[1] === profile.orgId) keys.add(child);
      } else {
        walk(child);
      }
    }
  };
  walk(profile.common);
  walk(profile.services);
  return [...keys];
};

/** A recent order for the home page: the OMS list row, plus the hold marker it does not carry. */
export const toVendorOverviewOrder = (row: OrderListRow): VendorOverviewOrder => ({
  ...toOrderSummary(row),
  onHold: row.heldAt !== null,
});

export const toVendorOverviewShipment = (
  row: RecentShipmentRow,
): VendorOverviewShipment => ({
  id: row.id,
  orderId: row.orderId,
  shipmentNumber: row.shipmentNumber,
  orderNumber: row.orderNumber,
  status: row.status,
  trackingStatus: row.trackingStatus,
  carrier: row.carrier,
  trackingNumber: row.trackingNumber,
  expectedDeliveryAt: row.expectedDeliveryAt?.toISOString() ?? null,
});
