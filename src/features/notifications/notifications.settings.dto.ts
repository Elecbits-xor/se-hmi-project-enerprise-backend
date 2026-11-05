import type { PortalType } from '../../shared/constants/constants.js';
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
 * One portal's view: every category, each with the events whose recipients are on that portal and
 * their effective state. An event reaching both portals would appear in both, switched separately.
 */
const toPortalSettings = (rows: SettingSwitch[], portalType: PortalType) =>
  NOTIFICATION_CATEGORIES.map((category) => {
    const categoryRow = rows.find(
      (row) =>
        row.portalType === portalType &&
        row.category === category &&
        row.eventType === SETTING_ANY,
    );
    return {
      category,
      label: NOTIFICATION_CATEGORY_LABELS[category],
      enabled: {
        inApp: categoryRow?.inAppEnabled ?? true,
        email: categoryRow?.emailEnabled ?? true,
      },
      events: eventTypes
        .filter((eventType) => {
          const entry = catalogue[eventType];
          return (
            entry.category === category && entry.recipientPortals.includes(portalType)
          );
        })
        .map((eventType) => {
          const entry = catalogue[eventType];
          return {
            eventType,
            label: entry.label,
            description: entry.description,
            mandatory: entry.mandatory,
            enabled: effectiveChannels(
              rows,
              { category, eventType, portalType },
              { mandatory: entry.mandatory },
            ),
          };
        }),
    };
  });

/** The platform's switches, split by the portal whose recipients they apply to. */
export const toPlatformNotificationSettings = (
  rows: SettingSwitch[],
): PlatformNotificationSettings => ({
  customer: toPortalSettings(rows, 'customer'),
  vendor: toPortalSettings(rows, 'vendor'),
});
