/**
 * Public surface of the vendor-profile module — the vendor's own profile: the sectioned
 * `vendor_profiles` row plus the service offerings it currently advertises (create, read,
 * update), and the platform's review of it (queue, verify, reject). Other code imports from
 * here, not from individual files inside the module.
 */
export { vendorProfileRoutes } from './vendor-profile.routes.js';
export {
  platformOrgVendorProfileRoutes,
  platformVendorProfilesRoutes,
} from './vendor-profile.platform.routes.js';
export { registerVendorProfileDocs } from './vendor-profile.docs.js';
export type { VendorProfileResponse } from './vendor-profile.schema.js';
