/**
 * Public surface of the vendor-profile module — the vendor's own profile: the sectioned
 * `vendor_profiles` row plus the service offerings it currently advertises (create, read,
 * update), the platform's review of it (queue, verify, reject), and the vendor home-page
 * overview built from the other vendor modules. Other code imports from here, not from
 * individual files inside the module.
 */
export { vendorProfileRoutes } from './vendor-profile.routes.js';
export { vendorOverviewRoutes } from './vendor-profile.overview.routes.js';
export {
  platformOrgVendorProfileRoutes,
  platformVendorProfilesRoutes,
} from './vendor-profile.platform.routes.js';
export { registerVendorProfileDocs } from './vendor-profile.docs.js';
export type {
  VendorOverviewResponse,
  VendorProfileResponse,
} from './vendor-profile.schema.js';
