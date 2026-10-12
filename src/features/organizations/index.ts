/**
 * Public surface of the organizations module — platform-side org administration
 * (the god-mode list) plus a customer's own-org profile (the Company tab). Other
 * code imports from here, not from individual files inside the module.
 */
export { organizationsRoutes } from './organizations.platform.routes.js';
export { adminOrganizationsRoutes } from './organizations.admin.routes.js';
export {
  enableVendorFaceRoutes,
  orgCreateRoutes,
  orgProfileRoutes,
} from './organizations.routes.js';
export { enableCustomerFaceRoutes } from './organizations.vendor.routes.js';
export { registerOrganizationsDocs } from './organizations.docs.js';
export type { OrganizationSummary, OrganizationList } from './organizations.schema.js';
