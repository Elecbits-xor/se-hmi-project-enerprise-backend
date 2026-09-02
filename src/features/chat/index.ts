/**
 * Public surface of the chat module: the two portal routers and the docs registration.
 * Everything else (service, repository, DTOs) is internal to the feature.
 */
export { customerChatRoutes } from './chat.routes.js';
export {
  customerPlatformChatRoutes,
  vendorPlatformChatRoutes,
} from './chat.platform-thread.routes.js';
export { vendorChatRoutes } from './chat.vendor.routes.js';
export { platformChatRoutes } from './chat.platform.routes.js';
export { registerChatDocs } from './chat.docs.js';
