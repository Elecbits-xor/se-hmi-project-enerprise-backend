/**
 * Public surface of the uploads module. Feature-type handlers register in
 * upload.registry.ts; other code only mounts the router.
 */
export { uploadRoutes } from './upload.routes.js';
export { vendorUploadRoutes } from './upload.vendor.routes.js';
export { platformUploadRoutes } from './upload.platform.routes.js';
