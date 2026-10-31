/**
 * Public surface of the ask-ai module: Elecbits' per-project Xoro switch (vendor tree), the
 * signed-in user's list of switched-on projects (neutral tree), and their OpenAPI registration.
 */
export { vendorAskAiRoutes } from './ask-ai.vendor.routes.js';
export { meAskAiRoutes } from './ask-ai.neutral.routes.js';
export { registerAskAiDocs } from './ask-ai.docs.js';
export type { AskAiProjectList, ProjectAskAi } from './ask-ai.types.js';
