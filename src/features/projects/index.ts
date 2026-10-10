/**
 * Public surface of the projects module. Other code imports from here, not from
 * individual files inside the module.
 */
export { projectsRoutes } from './projects.routes.js';
export { adminProjectsRoutes } from './projects.admin.routes.js';
export { platformProjectsRoutes } from './projects.platform.routes.js';
export type { ProjectSummary, ProjectList } from './projects.types.js';
