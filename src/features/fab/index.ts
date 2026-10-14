/**
 * Public surface of the fabrication module: the router. Gerber uploads for this project
 * kind go through the generic /uploads pipeline (fileType `gerber`).
 */
export { fabRoutes } from './fab.routes.js';
export { platformFabRoutes } from './fab.platform.routes.js';
export { vendorFabRoutes } from './fab.vendor.routes.js';
