/**
 * Public surface of the users module — the platform's cross-tenant user directory. Other
 * code imports from here, not from individual files inside the module.
 */
export { platformUsersRoutes } from './users.platform.routes.js';
export { registerUsersDocs } from './users.docs.js';
export type { PlatformUser, PlatformUserList } from './users.schema.js';
