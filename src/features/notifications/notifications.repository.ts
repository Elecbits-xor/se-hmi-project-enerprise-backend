import { and, eq, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  assemblyQuoteOffers,
  assemblyQuoteOrgSelections,
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  bomQuoteOrgSelections,
  boxbuildProjects,
  boxbuildQuoteOffers,
  boxbuildQuoteOrgSelections,
  boxbuildSections,
  chatMessages,
  emailDeliveries,
  fabProjects,
  fabQuoteOffers,
  fabQuoteOrgSelections,
  memberships,
  notificationRecipientPolicies,
  orders,
  notifications,
  orgNotificationSettings,
  orgRelationships,
  organizations,
  platformNotificationSettings,
  poPiAgreements,
  projects,
  rfqRecipients,
  sourcingProjects,
  users,
  type NewEmailDeliveryRow,
  type NewNotificationRow,
} from '../../db/schema/index.js';
import {
  ELECBITS_ORG_SLUG,
  OWNER_ROLE,
  isTimelineProjectType,
  type PortalType,
  type ProjectType,
} from '../../shared/constants/constants.js';
import { SETTING_ANY } from './notifications.constants.js';
import type {
  BoxBuildContext,
  EventRecipientPolicy,
  OrgFace,
  OrderParties,
  OrgSwitch,
  PoPiParticipants,
  ProjectContext,
  ProjectParties,
  QueuedDelivery,
  RecipientContact,
  SettingSwitch,
} from './notifications.types.js';

/**
 * Notification data access for the processor and email Lambdas — the inbox rows, the email
 * delivery rows and the recipient lookups. Every write is keyed by (event_id, membership_id), so
 * an event or job SQS delivers twice changes nothing the second time.
 */

/**
 * Members matching `where`, with their contact details — active users only. Every recipient
 * lookup goes through it, so who counts as reachable is decided once.
 */
const activeContacts = (
  db: DbClient,
  where: SQL | undefined,
): Promise<RecipientContact[]> =>
  db.orm
    .select({
      membershipId: memberships.id,
      orgId: memberships.orgId,
      portalType: memberships.portalType,
      email: users.email,
      fullName: users.fullName,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(users.isActive, true), where));

const distinctIds = (ids: (string | null)[]): string[] => [
  ...new Set(ids.filter((id): id is string => id !== null)),
];

/**
 * Who in one vendor org has priced a project. Sourcing offers carry no project id — they hang off
 * a BOM line's quote line — so that type joins up through the line; fab and assembly offers are
 * matched on their own denormalized project id. API-sourced offers have no author and drop out.
 * The customer org narrows the sourcing join: `bom_line_items` is indexed by org, not project.
 */
const listQuoters = (
  db: DbClient,
  type: ProjectContext['projectType'],
  ref: { projectId: string; customerOrgId: string; vendorOrgId: string },
): Promise<{ quotedBy: string | null }[]> => {
  if (type === 'component_sourcing') {
    return db.orm
      .selectDistinct({ quotedBy: bomQuoteOffers.quotedByMembershipId })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
      .innerJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
      .where(
        and(
          eq(bomLineItems.orgId, ref.customerOrgId),
          eq(bomLineItems.projectId, ref.projectId),
          eq(bomQuoteOffers.quotedByOrgId, ref.vendorOrgId),
          isNotNull(bomQuoteOffers.quotedByMembershipId),
        ),
      );
  }
  const offers = type === 'pcb_assembly' ? assemblyQuoteOffers : fabQuoteOffers;
  return db.orm
    .selectDistinct({ quotedBy: offers.quotedByMembershipId })
    .from(offers)
    .where(
      and(
        eq(offers.projectId, ref.projectId),
        eq(offers.quotedByOrgId, ref.vendorOrgId),
        isNotNull(offers.quotedByMembershipId),
      ),
    );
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
    selectionId?: string | null;
  }): Promise<BoxBuildContext | null> => {
    const [projectRows, vendorRows, sectionRows, quoterRows, acceptedRows] =
      await Promise.all([
        db.orm
          .select({
            projectName: boxbuildProjects.projectName,
            customerOrgId: organizations.id,
            customerOrgName: organizations.name,
            creatorMembershipId: boxbuildProjects.createdByMembershipId,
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
                editorMembershipId: boxbuildSections.updatedByMembershipId,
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
        ref.vendorOrgId
          ? db.orm
              .selectDistinct({ quotedBy: boxbuildQuoteOffers.quotedByMembershipId })
              .from(boxbuildQuoteOffers)
              .where(
                and(
                  eq(boxbuildQuoteOffers.projectId, ref.projectId),
                  eq(boxbuildQuoteOffers.quotedByOrgId, ref.vendorOrgId),
                  isNotNull(boxbuildQuoteOffers.quotedByMembershipId),
                ),
              )
          : [],
        // The accepted selection's vendor, plus who forwarded it and who priced the offer it
        // forwards — matched within the project, like the other quote types.
        ref.selectionId
          ? db.orm
              .select({
                id: organizations.id,
                name: organizations.name,
                selectedBy: boxbuildQuoteOrgSelections.selectedByMembershipId,
                quotedBy: boxbuildQuoteOffers.quotedByMembershipId,
              })
              .from(boxbuildQuoteOrgSelections)
              .innerJoin(
                organizations,
                eq(organizations.id, boxbuildQuoteOrgSelections.quotedByOrgId),
              )
              .leftJoin(
                boxbuildQuoteOffers,
                eq(boxbuildQuoteOffers.id, boxbuildQuoteOrgSelections.selectedOfferId),
              )
              .where(
                and(
                  eq(boxbuildQuoteOrgSelections.id, ref.selectionId),
                  eq(boxbuildQuoteOrgSelections.projectId, ref.projectId),
                ),
              )
              .limit(1)
          : [],
      ]);
    const project = projectRows[0];
    if (!project) return null;
    const section = sectionRows[0];
    const accepted = acceptedRows[0];
    return {
      customerOrg: { id: project.customerOrgId, name: project.customerOrgName },
      vendorOrg: vendorRows[0] ?? null,
      projectName: project.projectName,
      section: section ? { key: section.key, boardIndex: section.boardIndex } : null,
      creatorMembershipId: project.creatorMembershipId,
      sectionEditorMembershipId: section?.editorMembershipId ?? null,
      vendorQuoterIds: distinctIds(quoterRows.map((r) => r.quotedBy)),
      accepted: accepted
        ? {
            vendorOrg: { id: accepted.id, name: accepted.name },
            participantIds: distinctIds([accepted.selectedBy, accepted.quotedBy]),
          }
        : null,
    };
  },

  /**
   * A project's name and customer for any project type — chat and documents serve all four, box
   * build included — plus one named org. The type decides which detail table holds the name.
   * Null when the project or its detail row is gone.
   */
  findProjectParties: async (ref: {
    projectId: string;
    orgId: string | null;
  }): Promise<ProjectParties | null> => {
    const [projectRows, orgRows] = await Promise.all([
      db.orm
        .select({
          type: projects.type,
          customerOrgId: organizations.id,
          customerOrgName: organizations.name,
        })
        .from(projects)
        .innerJoin(organizations, eq(organizations.id, projects.orgId))
        .where(eq(projects.id, ref.projectId))
        .limit(1),
      ref.orgId
        ? db.orm
            .select({ id: organizations.id, name: organizations.name })
            .from(organizations)
            .where(eq(organizations.id, ref.orgId))
            .limit(1)
        : [],
    ]);
    const project = projectRows[0];
    if (!project) return null;
    const nameRows =
      project.type === 'boxbuild'
        ? await db.orm
            .select({ name: boxbuildProjects.projectName })
            .from(boxbuildProjects)
            .where(eq(boxbuildProjects.id, ref.projectId))
            .limit(1)
        : await (() => {
            const names = {
              component_sourcing: sourcingProjects,
              pcb_assembly: assemblyProjects,
              pcb_fabrication: fabProjects,
            }[project.type];
            return db.orm
              .select({ name: names.name })
              .from(names)
              .where(eq(names.id, ref.projectId))
              .limit(1);
          })();
    const name = nameRows[0]?.name;
    if (name === undefined) return null;
    return {
      projectType: project.type,
      projectName: name,
      customerOrg: { id: project.customerOrgId, name: project.customerOrgName },
      org: orgRows[0] ?? null,
    };
  },

  /** A member's name and sign-in email — the actor a template addresses or describes. Null when
   *  the membership is gone. */
  findMemberContact: async (
    membershipId: string,
  ): Promise<{ fullName: string | null; email: string } | null> => {
    const rows = await db.orm
      .select({ fullName: users.fullName, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** An org's name, for a rule that prints who acted; null when the org is gone. */
  findOrgName: async (orgId: string): Promise<string | null> => {
    const rows = await db.orm
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    return rows[0]?.name ?? null;
  },

  /** An order's number and both sides — the buyer is `orders.org_id`, the seller
   *  `seller_org_id`. Null when the order is gone. */
  findOrderParties: async (orderId: string): Promise<OrderParties | null> => {
    const buyer = alias(organizations, 'order_buyer');
    const seller = alias(organizations, 'order_seller');
    const rows = await db.orm
      .select({
        orderNumber: orders.orderNumber,
        customerId: buyer.id,
        customerName: buyer.name,
        sellerId: seller.id,
        sellerName: seller.name,
      })
      .from(orders)
      .innerJoin(buyer, eq(buyer.id, orders.orgId))
      .innerJoin(seller, eq(seller.id, orders.sellerOrgId))
      .where(eq(orders.id, orderId))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          orderNumber: row.orderNumber,
          customerOrg: { id: row.customerId, name: row.customerName },
          sellerOrg: { id: row.sellerId, name: row.sellerName },
        }
      : null;
  },

  /** Everyone who has posted in a chat thread — the participants of a message's other side,
   *  once the strategy keeps only those on that side's face. */
  listThreadPosters: async (threadId: string): Promise<string[]> => {
    const rows = await db.orm
      .selectDistinct({ id: chatMessages.senderMembershipId })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.threadId, threadId),
          isNotNull(chatMessages.senderMembershipId),
        ),
      );
    return distinctIds(rows.map((r) => r.id));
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
        creatorMembershipId: projects.createdByMembershipId,
      })
      .from(projects)
      .innerJoin(organizations, eq(organizations.id, projects.orgId))
      .where(eq(projects.id, ref.projectId))
      .limit(1);
    const project = projectRows[0];
    if (!project || !isTimelineProjectType(project.type)) return null;

    const detail = {
      component_sourcing: {
        names: sourcingProjects,
        selections: bomQuoteOrgSelections,
        offers: bomQuoteOffers,
      },
      pcb_assembly: {
        names: assemblyProjects,
        selections: assemblyQuoteOrgSelections,
        offers: assemblyQuoteOffers,
      },
      pcb_fabrication: {
        names: fabProjects,
        selections: fabQuoteOrgSelections,
        offers: fabQuoteOffers,
      },
    }[project.type];

    const [nameRows, vendorRows, acceptedRows, quoterRows] = await Promise.all([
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
      // Each accepted selection's vendor, plus who forwarded it and who priced the offer it
      // forwards — those two are that vendor's participants.
      ref.selectionIds.length > 0
        ? db.orm
            .select({
              id: organizations.id,
              name: organizations.name,
              selectedBy: detail.selections.selectedByMembershipId,
              quotedBy: detail.offers.quotedByMembershipId,
            })
            .from(detail.selections)
            .innerJoin(
              organizations,
              eq(organizations.id, detail.selections.quotedByOrgId),
            )
            .leftJoin(
              detail.offers,
              eq(detail.offers.id, detail.selections.selectedOfferId),
            )
            .where(
              and(
                inArray(detail.selections.id, ref.selectionIds),
                eq(detail.selections.projectId, ref.projectId),
              ),
            )
        : [],
      ref.vendorOrgId
        ? listQuoters(db, project.type, {
            projectId: ref.projectId,
            customerOrgId: project.customerOrgId,
            vendorOrgId: ref.vendorOrgId,
          })
        : [],
    ]);
    const name = nameRows[0]?.name;
    if (name === undefined) return null;
    return {
      projectType: project.type,
      projectName: name,
      customerOrg: { id: project.customerOrgId, name: project.customerOrgName },
      vendorOrg: vendorRows[0] ?? null,
      acceptedVendorOrgs: [
        ...new Map(acceptedRows.map((r) => [r.id, { id: r.id, name: r.name }])).values(),
      ],
      creatorMembershipId: project.creatorMembershipId,
      acceptedParticipantIds: distinctIds(
        acceptedRows.flatMap((r) => [r.selectedBy, r.quotedBy]),
      ),
      vendorQuoterIds: distinctIds(quoterRows.map((r) => r.quotedBy)),
    };
  },

  /** Elecbits' org id, for events sent to Elecbits itself; null where an environment has none. */
  findElecbitsOrgId: async (): Promise<string | null> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
      .limit(1);
    return rows[0]?.id ?? null;
  },

  /** Who issued a PO/PI agreement's PO and PI. Both null when the agreement is gone — the
   *  event still goes out, its participants are just unknown. */
  findPoPiParticipants: async (agreementId: string): Promise<PoPiParticipants> => {
    const rows = await db.orm
      .select({
        poIssuedBy: poPiAgreements.issuedByMembershipId,
        piIssuedBy: poPiAgreements.piIssuedByMembershipId,
      })
      .from(poPiAgreements)
      .where(eq(poPiAgreements.id, agreementId))
      .limit(1);
    return rows[0] ?? { poIssuedBy: null, piIssuedBy: null };
  },

  /**
   * The given members who are still active and still on one of `faces` — the participants
   * strategies. A recorded participant who left the org, or belongs to another org than the one
   * being notified, is dropped here, so participants can never reach past the event's parties.
   */
  listActiveContacts: async (
    membershipIds: string[],
    faces: OrgFace[],
  ): Promise<RecipientContact[]> =>
    membershipIds.length === 0 || faces.length === 0
      ? []
      : activeContacts(
          db,
          and(
            inArray(memberships.id, membershipIds),
            or(
              ...faces.map((f) =>
                and(
                  eq(memberships.orgId, f.orgId),
                  eq(memberships.portalType, f.portalType),
                ),
              ),
            ),
          ),
        ),

  /** The platform's recipient choice for one notification; undefined when it keeps the defaults. */
  findRecipientPolicy: async (
    eventType: string,
  ): Promise<EventRecipientPolicy | undefined> => {
    const rows = await db.orm
      .select({
        inAppStrategies: notificationRecipientPolicies.inAppStrategies,
        emailStrategies: notificationRecipientPolicies.emailStrategies,
        fixedEmails: notificationRecipientPolicies.fixedEmails,
      })
      .from(notificationRecipientPolicies)
      .where(eq(notificationRecipientPolicies.eventType, eventType))
      .limit(1);
    return rows[0];
  },

  /**
   * The platform settings rows that could apply to one event type: its category's rows naming
   * that event or '*', for every portal — the settings policy matches the recipient's.
   */
  listPlatformSettings: async (key: {
    category: string;
    eventType: string;
  }): Promise<SettingSwitch[]> =>
    db.orm
      .select({
        portalType: platformNotificationSettings.portalType,
        category: platformNotificationSettings.category,
        eventType: platformNotificationSettings.eventType,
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
   * The whole-system switches of the orgs an event's recipients belong to — one read for every
   * recipient org. Matched by org only; the processor pairs each with the recipient's own face.
   * An org face with no row has everything on.
   */
  listOrgSettings: async (orgIds: string[]): Promise<OrgSwitch[]> =>
    orgIds.length === 0
      ? []
      : db.orm
          .select({
            orgId: orgNotificationSettings.orgId,
            portalType: orgNotificationSettings.portalType,
            inAppEnabled: orgNotificationSettings.inAppEnabled,
            emailEnabled: orgNotificationSettings.emailEnabled,
          })
          .from(orgNotificationSettings)
          .where(inArray(orgNotificationSettings.orgId, orgIds)),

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
    activeContacts(
      db,
      and(eq(memberships.orgId, orgId), eq(memberships.portalType, portalType)),
    ),

  /**
   * The owners of an org's face — active users only. The `owners` recipient strategy. Matched the
   * way `isOwnerRole` matches, so it can never disagree with the owner gate.
   */
  listOrgOwners: async (
    orgId: string,
    portalType: PortalType,
  ): Promise<RecipientContact[]> =>
    activeContacts(
      db,
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.portalType, portalType),
        sql`lower(trim(${memberships.role})) = ${OWNER_ROLE}`,
      ),
    ),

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
