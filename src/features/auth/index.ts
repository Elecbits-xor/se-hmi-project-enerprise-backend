/**
 * Public surface of the auth module. Other code imports from here, not from
 * individual files inside the module.
 */
export { authAdminRoutes } from './auth.admin.routes.js';
export { authRoutes } from './auth.routes.js';
export type { AuthTokens, SignupResult } from './auth.types.js';
