import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  assemblyQuoteOrgSelections,
  bomQuoteOrgSelections,
  boxbuildProjects,
  boxbuildSections,
  emailDeliveries,
  fabProjects,
  fabQuoteOrgSelections,
  memberships,
  notifications,
  orgNotificationSettings,
  orgRelationships,
  organizations,
  platformNotificationSettings,
  projects,
  rfqRecipients,
  sourcingProjects,
  users,
  type NewEmailDeliveryRow,
  type NewNotificationRow,
} from '../../db/schema/index.js';
import {
  OWNER_ROLE,
  isTimelineProjectType,
  type PortalType,
  type ProjectType,
} from '../../shared/constants/constants.js';
import { SETTING_ANY } from './notifications.constants.js';
import type {
  BoxBuildContext,
  OrgSettingSwitch,
  ProjectContext,
  QueuedDelivery,
  RecipientContact,
  SettingSwitch,
} from './notifications.types.js';

/**
 * Notification data access for the processor and email Lambdas — the inbox rows, the email
 * delivery rows and the recipient lookups. Every write is keyed by (event_id, membership_id), so
 * an event or job SQS delivers twice changes nothing the second time.
 */

/** A recipient's contact details, as every member lookup below returns them. */
const contactColumns = {
  membershipId: memberships.id,
  orgId: memberships.orgId,
  portalType: memberships.portalType,
  email: users.email,
  fullName: users.fullName,
};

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

  /**
   * The parties and names a box build event's rule needs. Three small reads rather than one
   * join, because the vendor and the section are each optional. The section is matched within
   * the project, so an id from another project resolves to nothing. Null when the project is gone.
   */
  findBoxBuildContext: async (ref: {
    projectId: string;
    vendorOrgId: string | null;
    sectionId: string | null;
  }): Promise<BoxBuildContext | null> => {
    const [projectRows, vendorRows, sectionRows] = await Promise.all([
      db.orm
        .select({
          projectName: boxbuildProjects.projectName,
          customerOrgId: organizations.id,
          customerOrgName: organizations.name,
        })
        .from(boxbuildProjects)
        .innerJoin(organizations, eq(organizations.id, boxbuildProjects.orgId))
        .where(eq(boxbuildProjects.id, ref.projectId))
        .limit(1),
      ref.vendorOrgId
        ? db.orm
            .select({ id: organizations.id, name: organizations.name })
            .from(organizations)
            .where(eq(organizations.id, ref.vendorOrgId))
            .limit(1)
        : [],
      ref.sectionId
        ? db.orm
            .select({
              key: boxbuildSections.section,
              boardIndex: boxbuildSections.boardIndex,
            })
            .from(boxbuildSections)
            .where(
              and(
                eq(boxbuildSections.id, ref.sectionId),
                eq(boxbuildSections.projectId, ref.projectId),
              ),
            )
            .limit(1)
        : [],
    ]);
    const project = projectRows[0];
    if (!project) return null;
    return {
      customerOrg: { id: project.customerOrgId, name: project.customerOrgName },
      vendorOrg: vendorRows[0] ?? null,
      projectName: project.projectName,
      section: sectionRows[0] ?? null,
    };
  },

  /**
   * The parties and names a sourcing / assembly / fabrication event's rule needs. The project row
   * comes first, because its type decides which detail table holds the name and which selection
   * table holds the accepted vendors. Accepted selections are matched within the project, so an
   * id from another project resolves to nothing. Null when the project is gone, or is a type
   * these rules don't cover.
   */
  findProjectContext: async (ref: {
    projectId: string;
    vendorOrgId: string | null;
    selectionIds: string[];
  }): Promise<ProjectContext | null> => {
    const projectRows = await db.orm
      .select({
        type: projects.type,
        customerOrgId: organizations.id,
        customerOrgName: organizations.name,
      })
      .from(projects)
      .innerJoin(organizations, eq(organizations.id, projects.orgId))
      .where(eq(projects.id, ref.projectId))
      .limit(1);
    const project = projectRows[0];
    if (!project || !isTimelineProjectType(project.type)) return null;

    const detail = {
      component_sourcing: { names: sourcingProjects, selections: bomQuoteOrgSelections },
      pcb_assembly: { names: assemblyProjects, selections: assemblyQuoteOrgSelections },
      pcb_fabrication: { names: fabProjects, selections: fabQuoteOrgSelections },
    }[project.type];

    const [nameRows, vendorRows, acceptedRows] = await Promise.all([
      db.orm
        .select({ name: detail.names.name })
        .from(detail.names)
        .where(eq(detail.names.id, ref.projectId))
        .limit(1),
      ref.vendorOrgId
        ? db.orm
            .select({ id: organizations.id, name: organizations.name })
            .from(organizations)
            .where(eq(organizations.id, ref.vendorOrgId))
            .limit(1)
        : [],
      ref.selectionIds.length > 0
        ? db.orm
            .selectDistinct({ id: organizations.id, name: organizations.name })
            .from(detail.selections)
            .innerJoin(
              organizations,
              eq(organizations.id, detail.selections.quotedByOrgId),
            )
            .where(
              and(
                inArray(detail.selections.id, ref.selectionIds),
                eq(detail.selections.projectId, ref.projectId),
              ),
            )
        : [],
    ]);
    const name = nameRows[0]?.name;
    if (name === undefined) return null;
    return {
      projectType: project.type,
      projectName: name,
      customerOrg: { id: project.customerOrgId, name: project.customerOrgName },
      vendorOrg: vendorRows[0] ?? null,
      acceptedVendorOrgs: acceptedRows,
    };
  },

  /**
   * The platform settings rows that could apply to one event type: its category's rows naming
   * that event or '*'. Every scope is returned — the settings policy matches scopes.
   */
  listPlatformSettings: async (key: {
    category: string;
    eventType: string;
  }): Promise<SettingSwitch[]> =>
    db.orm
      .select({
        category: platformNotificationSettings.category,
        eventType: platformNotificationSettings.eventType,
        scope: platformNotificationSettings.scope,
        inAppEnabled: platformNotificationSettings.inAppEnabled,
        emailEnabled: platformNotificationSettings.emailEnabled,
      })
      .from(platformNotificationSettings)
      .where(
        and(
          eq(platformNotificationSettings.category, key.category),
          inArray(platformNotificationSettings.eventType, [key.eventType, SETTING_ANY]),
        ),
      ),

  /**
   * The same, for the orgs an event's recipients belong to — one read for every recipient org.
   * Matched by org only; the processor pairs each row with the recipient's own face.
   */
  listOrgSettings: async (key: {
    category: string;
    eventType: string;
    orgIds: string[];
  }): Promise<OrgSettingSwitch[]> => {
    if (key.orgIds.length === 0) return [];
    return db.orm
      .select({
        orgId: orgNotificationSettings.orgId,
        portalType: orgNotificationSettings.portalType,
        category: orgNotificationSettings.category,
        eventType: orgNotificationSettings.eventType,
        scope: orgNotificationSettings.scope,
        inAppEnabled: orgNotificationSettings.inAppEnabled,
        emailEnabled: orgNotificationSettings.emailEnabled,
      })
      .from(orgNotificationSettings)
      .where(
        and(
          inArray(orgNotificationSettings.orgId, key.orgIds),
          eq(orgNotificationSettings.category, key.category),
          inArray(orgNotificationSettings.eventType, [key.eventType, SETTING_ANY]),
        ),
      );
  },

  /** The vendors a project's RFQ reached whose relationship with the customer is still active —
   *  the same two facts `rfq.resolveInvitedVendor` gates on, so a revoked vendor hears nothing. */
  listRfqVendorOrgIds: async (projectId: string): Promise<string[]> => {
    const rows = await db.orm
      .select({ vendorOrgId: rfqRecipients.vendorOrgId })
      .from(rfqRecipients)
      .innerJoin(
        orgRelationships,
        and(
          eq(orgRelationships.customerOrgId, rfqRecipients.orgId),
          eq(orgRelationships.vendorOrgId, rfqRecipients.vendorOrgId),
          eq(orgRelationships.status, 'active'),
        ),
      )
      .where(eq(rfqRecipients.projectId, projectId));
    return rows.map((r) => r.vendorOrgId);
  },

  /** Every member of an org's face — active users only. The `allMembers` recipient strategy. */
  listOrgMembers: async (
    orgId: string,
    portalType: PortalType,
  ): Promise<RecipientContact[]> =>
    db.orm
      .select(contactColumns)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
          eq(users.isActive, true),
        ),
      ),

  /**
   * The owners of an org's face — active users only. The `owners` recipient strategy. Matched the
   * way `isOwnerRole` matches, so it can never disagree with the owner gate.
   */
  listOrgOwners: async (
    orgId: string,
    portalType: PortalType,
  ): Promise<RecipientContact[]> =>
    db.orm
      .select(contactColumns)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.portalType, portalType),
          eq(users.isActive, true),
          sql`lower(trim(${memberships.role})) = ${OWNER_ROLE}`,
        ),
      ),

  /** Named memberships with their contact details — active users only. */
  findMembershipContacts: async (
    membershipIds: string[],
  ): Promise<RecipientContact[]> => {
    if (membershipIds.length === 0) return [];
    return db.orm
      .select(contactColumns)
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
