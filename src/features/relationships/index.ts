export {
  adminCustomersRoutes,
  adminVendorsRoutes,
} from './relationships.admin.routes.js';
/**
 * Public surface of the relationships module — the `org_relationships` resource (the live
 * customer<->vendor links). Exposes each face's view of its partners: the customer's vendors
 * and the vendor's customers, which are the same rows read from opposite ends.
 *
 * A route file per tree (relationships.routes.ts / relationships.vendor.routes.ts) driving
 * one controller, matching the org-invites layout — the tree a router is mounted under is
 * what decides which end of the link the caller sits at.
 *
 * Links are CREATED by accepting a partner invite (features/org-invites), not here. Other
 * code imports from here, not from the individual files.
 */
export { customerVendorRoutes } from './relationships.routes.js';
export { vendorCustomerRoutes } from './relationships.vendor.routes.js';
export { registerRelationshipsDocs } from './relationships.docs.js';
export type {
  CustomerList,
  CustomerRelationship,
  VendorList,
  VendorRelationship,
} from './relationships.schema.js';
