/**
 * Public surface of the relationships module (customer<->vendor org links). Today it
 * exposes the customer's view of its vendors; the vendor portal's view of its customers
 * will live here too. Other code imports from here, not from the individual files.
 */
export {
  customerVendorInviteRoutes,
  customerVendorRoutes,
  vendorOnboardingRoutes,
} from './relationships.routes.js';
export { registerRelationshipsDocs } from './relationships.docs.js';
export type { VendorRelationship, VendorList } from './relationships.schema.js';
