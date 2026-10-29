import { catalogue } from './notifications.catalogue.js';
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_LABELS,
  SETTING_ANY,
} from './notifications.constants.js';
import { effectiveChannels } from './notifications.settings.policy.js';
import type {
  NotificationEventType,
  OrgNotificationSettings,
  OrgSwitch,
  PlatformNotificationSettings,
  SettingSwitch,
} from './notifications.types.js';
import { rules } from './rules/index.js';

/**
 * Settings rows -> response DTOs. Pure: the platform view is built from the code catalogue and the
 * stored rows, through the same settings policy the processor applies, so what the screen shows
 * and what the processor does can never disagree.
 */

/** No row means everything is on. */
export const toOrgNotificationSettings = (
  row: OrgSwitch | undefined,
): OrgNotificationSettings => ({
  inApp: row?.inAppEnabled ?? true,
  email: row?.emailEnabled ?? true,
});

const eventTypes = Object.keys(catalogue) as NotificationEventType[];

/**
 * Categories -> the endpoints that emit their events -> those events, each with its effective
 * state. The old `/component-sourcing` mount is left out: it is the same router as `/sourcing`,
 * so listing it would show every sourcing endpoint twice.
 */
export const toPlatformNotificationSettings = (
  rows: SettingSwitch[],
): PlatformNotificationSettings => ({
  categories: NOTIFICATION_CATEGORIES.map((category) => {
    const categoryRow = rows.find(
      (row) => row.category === category && row.eventType === SETTING_ANY,
    );
    const endpoints = new Map<
      string,
      PlatformNotificationSettings['categories'][number]['endpoints'][number]
    >();
    for (const eventType of eventTypes) {
      const entry = catalogue[eventType];
      if (entry.category !== category) continue;
      const emails = rules[eventType].sendEmail === true;
      const event = {
        eventType,
        label: entry.label,
        description: entry.description,
        mandatory: entry.mandatory,
        emails,
        enabled: effectiveChannels(
          rows,
          { category, eventType },
          { mandatory: entry.mandatory, sendEmail: emails },
        ),
      };
      for (const { method, path } of entry.emittedBy) {
        if (path.includes('/component-sourcing/')) continue;
        const key = `${method} ${path}`;
        const endpoint = endpoints.get(key) ?? { method, path, events: [] };
        endpoint.events.push(event);
        endpoints.set(key, endpoint);
      }
    }
    return {
      category,
      label: NOTIFICATION_CATEGORY_LABELS[category],
      enabled: {
        inApp: categoryRow?.inAppEnabled ?? true,
        email: categoryRow?.emailEnabled ?? true,
      },
      endpoints: [...endpoints.values()],
    };
  }),
});
