/**
 * Public surface of the auth module. Other code imports from here, not from
 * individual files inside the module.
 */
export { authPlatformRoutes } from './auth.platform.routes.js';
export { authRoutes } from './auth.routes.js';
export type { AuthTokens, SignupResult } from './auth.types.js';
