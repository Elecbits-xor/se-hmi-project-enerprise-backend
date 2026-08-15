/**
 * Public surface of the assembly module: the router. File uploads for this project
 * kind go through the generic /uploads pipeline (bom, gerber, pnp).
 */
export { assemblyRoutes } from './assembly.routes.js';
export { platformAssemblyRoutes } from './assembly.platform.routes.js';
export { vendorAssemblyRoutes } from './assembly.vendor.routes.js';
