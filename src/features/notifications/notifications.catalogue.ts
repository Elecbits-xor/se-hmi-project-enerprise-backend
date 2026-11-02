import type {
  CatalogueEntry,
  EmittingEndpoint,
  NotificationEventType,
} from './notifications.types.js';

/**
 * The notification catalogue — every event type with what a rule can't state statically: its
 * category (what settings switch it by), whether it can be switched off at all, who
 * acts and who hears, which recipient strategies it supports and uses by default, where it links
 * and which endpoints emit it (docs/44).
 *
 * Code is the source of truth; `db:seed-notification-events` mirrors it into
 * `notification_event_types` for reference. Typed as a total map over the event catalogue, so an
 * event added without its entry here fails to compile. Values only, so the Lambdas can import it.
 */

const C = '/customer/orgs/{orgId}';
const V = '/vendor/orgs/{orgId}';

const post = (path: string): EmittingEndpoint => ({ method: 'POST', path });
const put = (path: string): EmittingEndpoint => ({ method: 'PUT', path });
const patch = (path: string): EmittingEndpoint => ({ method: 'PATCH', path });

// `/component-sourcing` is the old mount of the same sourcing router, kept until the frontend
// switches (note 77) — both paths emit, so both are listed.
const SOURCING_MOUNTS = ['sourcing', 'component-sourcing'] as const;

const boxbuild = (path: string) => `${V}/boxbuild/projects/{projectId}${path}`;

// An event that reaches the other side of the record. Its defaults are today's behaviour: the
// whole counterparty org in-app, its owner by email.
const CROSS_ORG: CatalogueEntry['recipients'] = {
  supported: [
    'counterparty.everyone',
    'counterparty.owner',
    'myOrg.everyone',
    'myOrg.owner',
  ],
  defaults: { inApp: ['counterparty.everyone'], email: ['counterparty.owner'] },
};
// A cross-org event about a record the other side has already worked on, so its rule names
// participants there.
const CROSS_ORG_ON_RECORD: CatalogueEntry['recipients'] = {
  ...CROSS_ORG,
  supported: [...CROSS_ORG.supported, 'counterparty.participants'],
};
// An event with no other side — it only concerns the actor's own org.
const OWN_ORG: CatalogueEntry['recipients'] = {
  supported: ['myOrg.everyone', 'myOrg.owner', 'myOrg.participants'],
  defaults: { inApp: ['myOrg.everyone'], email: ['myOrg.owner'] },
};

export const catalogue: { [T in NotificationEventType]: CatalogueEntry } = {
  // --- Purchasing (PO/PI) ---------------------------------------------------------
  'po.issued': {
    category: 'purchasing',
    label: 'Purchase order received',
    description: 'A customer issued a purchase order to you.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'po_pi_agreement',
    recipients: CROSS_ORG,
    emittedBy: [post(`${C}/po/projects/{projectId}`)],
  },
  'po.accepted': {
    category: 'purchasing',
    label: 'Purchase order accepted',
    description: 'The vendor accepted your purchase order.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'po_pi_agreement',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(`${V}/po/projects/{projectId}/po-response`)],
  },
  'po.rejected': {
    category: 'purchasing',
    label: 'Purchase order rejected',
    description: 'The vendor rejected your purchase order.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'po_pi_agreement',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(`${V}/po/projects/{projectId}/po-response`)],
  },
  'pi.issued': {
    category: 'purchasing',
    label: 'Proforma invoice received',
    description: 'The vendor issued a proforma invoice against your purchase order.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'po_pi_agreement',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(`${V}/po/projects/{projectId}/pi`)],
  },
  'pi.accepted': {
    category: 'purchasing',
    label: 'Proforma invoice accepted',
    description: 'The customer accepted your proforma invoice.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'po_pi_agreement',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(`${C}/po/projects/{projectId}/pi-response`)],
  },
  'pi.rejected': {
    category: 'purchasing',
    label: 'Proforma invoice rejected',
    description: 'The customer rejected your proforma invoice.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'po_pi_agreement',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(`${C}/po/projects/{projectId}/pi-response`)],
  },

  // --- Box build -----------------------------------------------------------------------
  'boxbuild.requirements_submitted': {
    category: 'boxbuild',
    label: 'Box build requirements submitted',
    description: 'A customer submitted box build requirements for your review.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'boxbuild_review',
    recipients: CROSS_ORG,
    emittedBy: [post(`${C}/boxbuild/projects/{projectId}/submit-requirements`)],
  },
  'boxbuild.section_approved': {
    category: 'boxbuild',
    label: 'Requirement section approved',
    description: 'The vendor approved one section of your requirements.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/sections/{sectionId}/approve'))],
  },
  'boxbuild.all_sections_approved': {
    category: 'boxbuild',
    label: 'All requirement sections approved',
    description: 'The vendor approved every section of your requirements.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/review/approve-all'))],
  },
  'boxbuild.section_rejected': {
    category: 'boxbuild',
    label: 'Requirement section rejected',
    description: 'The vendor rejected one section of your requirements.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/sections/{sectionId}/reject'))],
  },
  'boxbuild.section_changes_requested': {
    category: 'boxbuild',
    label: 'Changes requested on a section',
    description: 'The vendor asked for changes to one section of your requirements.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/sections/{sectionId}/request-changes'))],
  },
  'boxbuild.all_sections_sent_back': {
    category: 'boxbuild',
    label: 'All requirement sections sent back',
    description: 'The vendor sent every section of your requirements back for changes.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/review/send-all-back'))],
  },
  'boxbuild.stage_started': {
    category: 'boxbuild',
    label: 'Production stage started',
    description: 'The vendor started a production stage.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/production/stages/{stage}/start'))],
  },
  'boxbuild.stage_completed': {
    category: 'boxbuild',
    label: 'Production stage completed',
    description: 'The vendor completed a production stage.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [post(boxbuild('/production/stages/{stage}/complete'))],
  },
  'boxbuild.stage_status_set': {
    category: 'boxbuild',
    label: 'Production stage status changed',
    description: 'The vendor changed the status of a production stage.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(boxbuild('/production/stages/{stage}/status'))],
  },
  'boxbuild.rework_updated': {
    category: 'boxbuild',
    label: 'Rework ticket updated',
    description: 'The vendor updated a rework ticket on a unit.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [patch(boxbuild('/production/rework/{ticketId}'))],
  },

  // --- RFQ ---------------------------------------------------------------------------
  'rfq.sent': {
    category: 'rfq',
    label: 'RFQ received',
    description: 'A customer shared a project with you for a quote.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    recipients: CROSS_ORG,
    emittedBy: [post(`${C}/rfq/projects/{projectId}/recipients`)],
  },

  // --- Component Sourcing --------------------------------------------------------
  'sourcing.project_received': {
    category: 'sourcing',
    label: 'New project to source',
    description:
      'A customer created a Component Sourcing project that was shared with you to source.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    recipients: CROSS_ORG,
    emittedBy: SOURCING_MOUNTS.map((m) => post(`${C}/${m}/projects`)),
  },
  'sourcing.quote_drafted': {
    category: 'sourcing',
    label: 'Teammate priced a project',
    description: 'A teammate priced a project; it reaches the customer once forwarded.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    recipients: OWN_ORG,
    emittedBy: SOURCING_MOUNTS.map((m) => post(`${V}/${m}/projects/{projectId}/quotes`)),
  },
  'sourcing.quote_submitted': {
    category: 'sourcing',
    label: 'Quote received',
    description: 'A vendor sent a quote on your project.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: SOURCING_MOUNTS.map((m) =>
      put(`${V}/${m}/projects/{projectId}/quotes/selection`),
    ),
  },
  'sourcing.quote_withdrawn': {
    category: 'sourcing',
    label: 'Quote withdrawn',
    description: 'A vendor withdrew a quote it had sent on your project.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: SOURCING_MOUNTS.map((m) =>
      put(`${V}/${m}/projects/{projectId}/quotes/selection`),
    ),
  },
  'sourcing.quote_accepted': {
    category: 'sourcing',
    label: 'Quote accepted',
    description: 'The customer accepted your quote.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: SOURCING_MOUNTS.map((m) =>
      patch(`${C}/${m}/projects/{projectId}/selections`),
    ),
  },

  // --- PCB Assembly --------------------------------------------------------------
  'assembly.project_received': {
    category: 'assembly',
    label: 'New project to source',
    description:
      'A customer created a PCB Assembly project that was shared with you to source.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    recipients: CROSS_ORG,
    emittedBy: [post(`${C}/assembly/projects`)],
  },
  'assembly.quote_drafted': {
    category: 'assembly',
    label: 'Teammate priced a project',
    description: 'A teammate priced a project; it reaches the customer once forwarded.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    recipients: OWN_ORG,
    emittedBy: [post(`${V}/assembly/projects/{projectId}/quotes`)],
  },
  'assembly.quote_submitted': {
    category: 'assembly',
    label: 'Quote received',
    description: 'A vendor sent a quote on your project.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(`${V}/assembly/projects/{projectId}/quotes/selection`)],
  },
  'assembly.quote_withdrawn': {
    category: 'assembly',
    label: 'Quote withdrawn',
    description: 'A vendor withdrew a quote it had sent on your project.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(`${V}/assembly/projects/{projectId}/quotes/selection`)],
  },
  'assembly.quote_accepted': {
    category: 'assembly',
    label: 'Quote accepted',
    description: 'The customer accepted your quote.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(`${C}/assembly/projects/{projectId}/quotes/selection`)],
  },

  // --- PCB Fabrication -----------------------------------------------------------
  'fab.project_received': {
    category: 'fab',
    label: 'New project to source',
    description:
      'A customer created a PCB Fabrication project that was shared with you to source.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    recipients: CROSS_ORG,
    emittedBy: [post(`${C}/fab/projects`)],
  },
  'fab.quote_drafted': {
    category: 'fab',
    label: 'Teammate priced a project',
    description: 'A teammate priced a project; it reaches the customer once forwarded.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    recipients: OWN_ORG,
    emittedBy: [post(`${V}/fab/projects/{projectId}/quotes`)],
  },
  'fab.quote_submitted': {
    category: 'fab',
    label: 'Quote received',
    description: 'A vendor sent a quote on your project.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(`${V}/fab/projects/{projectId}/quotes/selection`)],
  },
  'fab.quote_withdrawn': {
    category: 'fab',
    label: 'Quote withdrawn',
    description: 'A vendor withdrew a quote it had sent on your project.',
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(`${V}/fab/projects/{projectId}/quotes/selection`)],
  },
  'fab.quote_accepted': {
    category: 'fab',
    label: 'Quote accepted',
    description: 'The customer accepted your quote.',
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    recipients: CROSS_ORG_ON_RECORD,
    emittedBy: [put(`${C}/fab/projects/{projectId}/quotes/selection`)],
  },
};
