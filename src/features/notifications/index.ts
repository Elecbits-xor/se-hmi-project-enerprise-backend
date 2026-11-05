/**
 * Public surface of the notifications feature for the API: the inbox, settings and recipient
 * policy routes, and their docs.
 * The event side (`notify`, `withNotifications`, emitters) is imported directly by the features
 * that emit, and the processing side is reached only from `src/lambdas/`.
 */
export { notificationInboxRoutes } from './notifications.inbox.routes.js';
export { platformRecipientPoliciesRoutes } from './notifications.recipient-policies.routes.js';
export { registerNotificationsDocs } from './notifications.inbox.docs.js';
export {
  notificationSettingsRoutes,
  platformNotificationSettingsRoutes,
} from './notifications.settings.routes.js';
