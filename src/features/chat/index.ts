/**
 * Public surface of the chat module: the three portal routers (project-scoped chat + each
 * portal's unread badge) and the docs registration. Everything else (service, repository, DTOs)
 * is internal to the feature.
 */
export { customerChatRoutes, customerChatUnreadRoutes } from './chat.routes.js';
export { vendorChatRoutes, vendorChatUnreadRoutes } from './chat.vendor.routes.js';
export { platformChatRoutes, platformChatUnreadRoutes } from './chat.platform.routes.js';
export { registerChatDocs } from './chat.docs.js';
