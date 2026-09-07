/**
 * Public surface of the chat module: one router per portal (project-scoped chat plus that
 * portal's unread badge, all on the same router) and the docs registration. Everything else
 * (service, repository, DTOs) is internal to the feature.
 */
export { customerChatRoutes } from './chat.routes.js';
export { vendorChatRoutes } from './chat.vendor.routes.js';
export { platformChatRoutes } from './chat.platform.routes.js';
export { registerChatDocs } from './chat.docs.js';
