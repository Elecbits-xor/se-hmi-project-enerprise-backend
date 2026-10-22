import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  emailDeliveries,
  memberships,
  notifications,
  projects,
  users,
  type NewEmailDeliveryRow,
  type NewNotificationRow,
} from '../../db/schema/index.js';
import type { ProjectType } from '../../shared/constants/constants.js';
import type { QueuedDelivery, RecipientContact } from './notifications.types.js';

/**
 * Notification data access for the processor and email Lambdas — the inbox rows, the email
 * delivery rows and the recipient lookups. Every write is keyed by (event_id, membership_id), so
 * an event or job SQS delivers twice changes nothing the second time.
 */

export const createNotificationsRepository = (db: DbClient) => ({
  /**
   * Write one event's inbox rows and email deliveries together. One transaction so a crash
   * between them can't leave people with a notification but no email (or the reverse) — SQS
   * redelivers the event and the whole set is retried. ON CONFLICT DO NOTHING on the unique
   * (event_id, membership_id) is what makes that retry harmless.
   */
  saveForEvent: async (rows: {
    notifications: NewNotificationRow[];
    deliveries: NewEmailDeliveryRow[];
  }): Promise<void> =>
    db.transaction(async (tx) => {
      if (rows.notifications.length > 0) {
        await tx.orm
          .insert(notifications)
          .values(rows.notifications)
          .onConflictDoNothing({
            target: [notifications.eventId, notifications.membershipId],
          });
      }
      if (rows.deliveries.length > 0) {
        await tx.orm
          .insert(emailDeliveries)
          .values(rows.deliveries)
          .onConflictDoNothing({
            target: [emailDeliveries.eventId, emailDeliveries.membershipId],
          });
      }
    }),

  /** This event's deliveries not yet sent. Read after the save rather than taken from the
   *  insert's RETURNING, so a retried event re-queues what an earlier attempt failed to. */
  listQueuedDeliveries: async (eventId: string): Promise<QueuedDelivery[]> =>
    db.orm
      .select({ id: emailDeliveries.id, toEmail: emailDeliveries.toEmail })
      .from(emailDeliveries)
      .where(
        and(eq(emailDeliveries.eventId, eventId), eq(emailDeliveries.status, 'queued')),
      ),

  /** A project's type, for the notification's link target; null when the project is gone. */
  findProjectType: async (projectId: string): Promise<ProjectType | null> => {
    const rows = await db.orm
      .select({ type: projects.type })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    return rows[0]?.type ?? null;
  },

  /** Named memberships with their contact details — active users only. */
  findMembershipContacts: async (
    membershipIds: string[],
  ): Promise<RecipientContact[]> => {
    if (membershipIds.length === 0) return [];
    return db.orm
      .select({
        membershipId: memberships.id,
        orgId: memberships.orgId,
        portalType: memberships.portalType,
        email: users.email,
        fullName: users.fullName,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(inArray(memberships.id, membershipIds), eq(users.isActive, true)));
  },

  /**
   * Take the send lease on a delivery: only a row still `queued` whose lease is free or expired.
   * Returns the attempt number it now holds, or null when another invocation holds it or it is
   * no longer queued — the caller then skips the job.
   */
  claimDelivery: async (
    id: string,
    leaseSeconds: number,
  ): Promise<{ attempts: number } | null> => {
    const rows = await db.orm
      .update(emailDeliveries)
      .set({
        lockedUntil: sql`now() + make_interval(secs => ${leaseSeconds})`,
        attempts: sql`${emailDeliveries.attempts} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(emailDeliveries.id, id),
          eq(emailDeliveries.status, 'queued'),
          or(
            isNull(emailDeliveries.lockedUntil),
            lt(emailDeliveries.lockedUntil, sql`now()`),
          ),
        ),
      )
      .returning({ attempts: emailDeliveries.attempts });
    return rows[0] ?? null;
  },

  markSent: async (id: string, sesMessageId: string | null): Promise<void> => {
    await db.orm
      .update(emailDeliveries)
      .set({
        status: 'sent',
        sesMessageId,
        error: null,
        lockedUntil: null,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(emailDeliveries.id, id));
  },

  markFailed: async (id: string, error: string): Promise<void> => {
    await db.orm
      .update(emailDeliveries)
      .set({ status: 'failed', error, lockedUntil: null, updatedAt: new Date() })
      .where(eq(emailDeliveries.id, id));
  },

  /** Give the lease back after a retryable failure, so SQS's redelivery can claim it again. */
  releaseDelivery: async (id: string, error: string): Promise<void> => {
    await db.orm
      .update(emailDeliveries)
      .set({ error, lockedUntil: null, updatedAt: new Date() })
      .where(eq(emailDeliveries.id, id));
  },
});

export type NotificationsRepository = ReturnType<typeof createNotificationsRepository>;
