import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  orgNotificationSettings,
  platformNotificationSettings,
} from '../../db/schema/index.js';
import type { PortalType } from '../../shared/constants/constants.js';
import type { OrgFace, OrgSwitch, SettingSwitch } from './notifications.types.js';

/**
 * Settings data access for the API — the org switches and the platform rows. Kept apart from the
 * Lambdas' `notifications.repository.ts`, which only reads these, so the API's writes never ship
 * in a Lambda bundle.
 *
 * A switch with both channels on is DELETED rather than stored: a missing row already means on,
 * so the tables only ever hold what is switched off.
 */

type ChannelSwitch = { inApp: boolean; email: boolean };

const allOn = (s: ChannelSwitch) => s.inApp && s.email;

export const createNotificationSettingsRepository = (db: DbClient) => ({
  findOrgSwitch: async (face: OrgFace): Promise<OrgSwitch | undefined> => {
    const rows = await db.orm
      .select({
        orgId: orgNotificationSettings.orgId,
        portalType: orgNotificationSettings.portalType,
        inAppEnabled: orgNotificationSettings.inAppEnabled,
        emailEnabled: orgNotificationSettings.emailEnabled,
      })
      .from(orgNotificationSettings)
      .where(
        and(
          eq(orgNotificationSettings.orgId, face.orgId),
          eq(orgNotificationSettings.portalType, face.portalType),
        ),
      )
      .limit(1);
    return rows[0];
  },

  saveOrgSwitch: async (
    face: OrgFace,
    next: ChannelSwitch,
    membershipId: string,
  ): Promise<void> => {
    if (allOn(next)) {
      await db.orm
        .delete(orgNotificationSettings)
        .where(
          and(
            eq(orgNotificationSettings.orgId, face.orgId),
            eq(orgNotificationSettings.portalType, face.portalType),
          ),
        );
      return;
    }
    const values = {
      inAppEnabled: next.inApp,
      emailEnabled: next.email,
      updatedByMembershipId: membershipId,
      updatedAt: new Date(),
    };
    await db.orm
      .insert(orgNotificationSettings)
      .values({ orgId: face.orgId, portalType: face.portalType, ...values })
      .onConflictDoUpdate({
        target: [orgNotificationSettings.orgId, orgNotificationSettings.portalType],
        set: values,
      });
  },

  listPlatformRows: async (): Promise<SettingSwitch[]> =>
    db.orm
      .select({
        portalType: platformNotificationSettings.portalType,
        category: platformNotificationSettings.category,
        eventType: platformNotificationSettings.eventType,
        inAppEnabled: platformNotificationSettings.inAppEnabled,
        emailEnabled: platformNotificationSettings.emailEnabled,
      })
      .from(platformNotificationSettings),

  /** Apply a batch of platform changes in one transaction — a half-applied batch is a state
   *  nobody chose. */
  applyPlatformChanges: async (
    changes: (ChannelSwitch & {
      portalType: PortalType;
      category: string;
      eventType: string;
    })[],
    membershipId: string,
  ): Promise<void> =>
    db.transaction(async (tx) => {
      for (const change of changes) {
        const key = and(
          eq(platformNotificationSettings.portalType, change.portalType),
          eq(platformNotificationSettings.category, change.category),
          eq(platformNotificationSettings.eventType, change.eventType),
        );
        if (allOn(change)) {
          await tx.orm.delete(platformNotificationSettings).where(key);
          continue;
        }
        const values = {
          inAppEnabled: change.inApp,
          emailEnabled: change.email,
          updatedByMembershipId: membershipId,
          updatedAt: new Date(),
        };
        await tx.orm
          .insert(platformNotificationSettings)
          .values({
            portalType: change.portalType,
            category: change.category,
            eventType: change.eventType,
            ...values,
          })
          .onConflictDoUpdate({
            target: [
              platformNotificationSettings.portalType,
              platformNotificationSettings.category,
              platformNotificationSettings.eventType,
            ],
            set: values,
          });
      }
    }),
});

export type NotificationSettingsRepository = ReturnType<
  typeof createNotificationSettingsRepository
>;
