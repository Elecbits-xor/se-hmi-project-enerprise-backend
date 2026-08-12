/**
 * Public surface of the organizations module (platform-side org administration).
 * Other code imports from here, not from individual files inside the module.
 */
export { organizationsRoutes } from './organizations.platform.routes.js';
export { registerOrganizationsDocs } from './organizations.docs.js';
export type { OrganizationSummary, OrganizationList } from './organizations.schema.js';
