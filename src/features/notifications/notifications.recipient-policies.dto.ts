import { catalogue } from './notifications.catalogue.js';
import {
  INBOX_PORTALS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_LABELS,
  RECIPIENT_STRATEGIES,
  RECIPIENT_STRATEGY_LABELS,
} from './notifications.constants.js';
import { strategiesFor } from './notifications.recipients.js';
import type {
  ChannelStrategies,
  NotificationEventType,
  RecipientPolicies,
  StoredRecipientPolicy,
} from './notifications.types.js';

/**
 * Policy rows -> the platform's recipient screen. Pure: built from the code catalogue and the
 * stored rows through `strategiesFor`, the function the processor uses, so what the screen calls
 * effective is what the processor does.
 */

const eventTypes = Object.keys(catalogue) as NotificationEventType[];

// The catalogue's lists are readonly; the response's are plain arrays.
const copy = (c: ChannelStrategies) => ({ inApp: [...c.inApp], email: [...c.email] });

export const toRecipientPolicies = (rows: StoredRecipientPolicy[]): RecipientPolicies => {
  const byEvent = new Map(rows.map((row) => [row.eventType, row]));
  return {
    strategies: RECIPIENT_STRATEGIES.map((key) => ({
      key,
      ...RECIPIENT_STRATEGY_LABELS[key],
    })),
    categories: NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      label: NOTIFICATION_CATEGORY_LABELS[category],
      events: eventTypes
        .filter((eventType) => catalogue[eventType].category === category)
        .map((eventType) => {
          const entry = catalogue[eventType];
          const row = byEvent.get(eventType);
          return {
            eventType,
            label: entry.label,
            description: entry.description,
            // Only the two inboxes; the platform has none.
            recipientPortals: INBOX_PORTALS.filter((portal) =>
              entry.recipientPortals.includes(portal),
            ),
            supported: [...entry.recipients.supported],
            default: copy(entry.recipients.defaults),
            selected: {
              inApp: row?.inAppStrategies ?? null,
              email: row?.emailStrategies ?? null,
            },
            effective: copy(strategiesFor(entry.recipients, row).strategies),
          };
        }),
    })),
  };
};
