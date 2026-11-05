import { and, eq, isNull } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { notificationRecipientPolicies } from '../../db/schema/index.js';
import type { RecipientStrategy, StoredRecipientPolicy } from './notifications.types.js';

/**
 * Recipient policy data access for the API — the platform's writes. Kept apart from the Lambdas'
 * `notifications.repository.ts`, which only reads one row per event, so these writes never ship
 * in a Lambda bundle.
 *
 * Only overrides are stored: a row whose channels are both back on the default is DELETED, so the
 * table only ever holds what the platform changed.
 */

/** undefined = leave the channel as it is; null = back to the default. */
type ChannelChange = readonly RecipientStrategy[] | null | undefined;

export const createRecipientPoliciesRepository = (db: DbClient) => ({
  listPolicies: async (): Promise<StoredRecipientPolicy[]> =>
    db.orm
      .select({
        eventType: notificationRecipientPolicies.eventType,
        inAppStrategies: notificationRecipientPolicies.inAppStrategies,
        emailStrategies: notificationRecipientPolicies.emailStrategies,
      })
      .from(notificationRecipientPolicies),

  /** Apply a batch in one transaction — a half-applied batch is a state nobody chose. Only the
   *  channels a change names are written, so a channel left out keeps its stored choice. */
  applyChanges: async (
    changes: { eventType: string; inApp?: ChannelChange; email?: ChannelChange }[],
    membershipId: string,
  ): Promise<void> =>
    db.transaction(async (tx) => {
      for (const change of changes) {
        const channels = {
          ...(change.inApp !== undefined && {
            inAppStrategies: change.inApp === null ? null : [...change.inApp],
          }),
          ...(change.email !== undefined && {
            emailStrategies: change.email === null ? null : [...change.email],
          }),
        };
        const audit = { updatedByMembershipId: membershipId, updatedAt: new Date() };
        await tx.orm
          .insert(notificationRecipientPolicies)
          .values({ eventType: change.eventType, ...channels, ...audit })
          .onConflictDoUpdate({
            target: notificationRecipientPolicies.eventType,
            set: { ...channels, ...audit },
          });
        await tx.orm.delete(notificationRecipientPolicies).where(
          and(
            eq(notificationRecipientPolicies.eventType, change.eventType),
            isNull(notificationRecipientPolicies.inAppStrategies),
            isNull(notificationRecipientPolicies.emailStrategies),
            // Fixed addresses are seeded in the db, not set here: resetting the strategies
            // must not delete them with the row.
            isNull(notificationRecipientPolicies.fixedEmails),
          ),
        );
      }
    }),
});

export type RecipientPoliciesRepository = ReturnType<
  typeof createRecipientPoliciesRepository
>;
