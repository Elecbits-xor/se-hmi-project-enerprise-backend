import createError from 'http-errors';
import type { Logger } from 'pino';
import { catalogue } from './notifications.catalogue.js';
import { SETTING_ANY } from './notifications.constants.js';
import type { NotificationSettingsRepository } from './notifications.settings.repository.js';
import {
  toOrgNotificationSettings,
  toPlatformNotificationSettings,
} from './notifications.settings.dto.js';
import type {
  OrgFace,
  OrgNotificationSettings,
  PlatformNotificationSettings,
  UpdateOrgNotificationSettingsInput,
  UpdatePlatformNotificationSettingsInput,
} from './notifications.types.js';

/**
 * Notification settings (docs/44). An org has one switch per channel for its whole notification
 * system; only the platform switches categories and single events. Everything is on until switched
 * off, and mandatory events can never be switched off.
 */
export const createNotificationSettingsService = (deps: {
  repo: NotificationSettingsRepository;
  log: Logger;
}) => {
  const { repo, log } = deps;

  const getForOrg = async (face: OrgFace): Promise<OrgNotificationSettings> =>
    toOrgNotificationSettings(await repo.findOrgSwitch(face));

  /** Only the channels sent change; the other keeps its current state. */
  const updateForOrg = async (
    face: OrgFace,
    input: UpdateOrgNotificationSettingsInput,
    membershipId: string,
  ): Promise<OrgNotificationSettings> => {
    const current = await getForOrg(face);
    const next = {
      inApp: input.inApp ?? current.inApp,
      email: input.email ?? current.email,
    };
    await repo.saveOrgSwitch(face, next, membershipId);
    log.info({ ...face, membershipId, ...next }, 'org notification settings updated');
    return next;
  };

  const getForPlatform = async (): Promise<PlatformNotificationSettings> =>
    toPlatformNotificationSettings(await repo.listPlatformRows());

  /**
   * Every change is checked against the catalogue before any is written: an unknown event, one
   * outside the category it is filed under, one switched on a portal that never receives it, or
   * switching a mandatory event off refuses the whole batch. Switching a whole category off is
   * allowed, on either portal — its mandatory events still go out.
   */
  const updateForPlatform = async (
    input: UpdatePlatformNotificationSettingsInput,
    membershipId: string,
  ): Promise<PlatformNotificationSettings> => {
    for (const change of input.settings) {
      if (change.eventType === SETTING_ANY) continue;
      const entry = Object.hasOwn(catalogue, change.eventType)
        ? catalogue[change.eventType as keyof typeof catalogue]
        : undefined;
      if (!entry || entry.category !== change.category) {
        throw createError(
          422,
          `${change.eventType} is not a notification in ${change.category}`,
          { code: 'NOTIFICATION_EVENT_UNKNOWN' },
        );
      }
      // A switch for a portal the event never reaches would change nothing and never show.
      if (!entry.recipientPortals.includes(change.portalType)) {
        throw createError(
          422,
          `${change.eventType} is not received on the ${change.portalType} portal`,
          { code: 'NOTIFICATION_EVENT_NOT_ON_PORTAL' },
        );
      }
      if (entry.mandatory && !(change.inApp && change.email)) {
        throw createError(
          422,
          `${change.eventType} is mandatory and cannot be switched off`,
          {
            code: 'NOTIFICATION_EVENT_MANDATORY',
          },
        );
      }
    }
    await repo.applyPlatformChanges(input.settings, membershipId);
    log.info(
      { membershipId, changes: input.settings },
      'platform notification settings updated',
    );
    return getForPlatform();
  };

  return { getForOrg, updateForOrg, getForPlatform, updateForPlatform };
};

export type NotificationSettingsService = ReturnType<
  typeof createNotificationSettingsService
>;
