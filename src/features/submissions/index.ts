/**
 * Public surface of the submissions module. Other code imports from here, not from
 * individual files inside the module.
 */
export { submissionsRoutes } from './submissions.routes.js';
export { platformSubmissionsRoutes } from './submissions.platform.routes.js';
export { registerSubmissionsDocs } from './submissions.docs.js';
export type { Submission } from './submissions.schema.js';
