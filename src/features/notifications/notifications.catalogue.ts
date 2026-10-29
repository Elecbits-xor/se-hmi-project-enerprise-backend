import {
  PROJECT_TYPES,
  TIMELINE_PROJECT_TYPES,
} from '../../shared/constants/constants.js';
import type {
  CatalogueEntry,
  EmittingEndpoint,
  NotificationEventType,
} from './notifications.types.js';

/**
 * The notification catalogue — every event type with what a rule can't state statically: its
 * category and scope (what settings switch it by), whether it can be switched off at all, who
 * acts and who hears, where it links and which endpoints emit it (docs/44).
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

/** Every project type, box build included: its flow raises POs too. */
const anyProject = { scopeKind: 'project_type', scopes: PROJECT_TYPES } as const;
/** Sourcing, assembly and fabrication — the services the RFQ flow serves. */
const quotedProject = {
  scopeKind: 'project_type',
  scopes: TIMELINE_PROJECT_TYPES,
} as const;
/** An event that belongs to one service is switched as a whole. */
const unscoped = { scopeKind: null, scopes: [] } as const;

const boxbuild = (path: string) => `${V}/boxbuild/projects/{projectId}${path}`;

export const catalogue: { [T in NotificationEventType]: CatalogueEntry } = {
  // --- Purchasing (PO/PI) ---------------------------------------------------------
  'po.issued': {
    category: 'purchasing',
    label: 'Purchase order received',
    description: 'A customer issued a purchase order to you.',
    ...anyProject,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'po_pi_agreement',
    emittedBy: [post(`${C}/po/projects/{projectId}`)],
  },
  'po.accepted': {
    category: 'purchasing',
    label: 'Purchase order accepted',
    description: 'The vendor accepted your purchase order.',
    ...anyProject,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'po_pi_agreement',
    emittedBy: [post(`${V}/po/projects/{projectId}/po-response`)],
  },
  'po.rejected': {
    category: 'purchasing',
    label: 'Purchase order rejected',
    description: 'The vendor rejected your purchase order.',
    ...anyProject,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'po_pi_agreement',
    emittedBy: [post(`${V}/po/projects/{projectId}/po-response`)],
  },
  'pi.issued': {
    category: 'purchasing',
    label: 'Proforma invoice received',
    description: 'The vendor issued a proforma invoice against your purchase order.',
    ...anyProject,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'po_pi_agreement',
    emittedBy: [post(`${V}/po/projects/{projectId}/pi`)],
  },
  'pi.accepted': {
    category: 'purchasing',
    label: 'Proforma invoice accepted',
    description: 'The customer accepted your proforma invoice.',
    ...anyProject,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'po_pi_agreement',
    emittedBy: [post(`${C}/po/projects/{projectId}/pi-response`)],
  },
  'pi.rejected': {
    category: 'purchasing',
    label: 'Proforma invoice rejected',
    description: 'The customer rejected your proforma invoice.',
    ...anyProject,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'po_pi_agreement',
    emittedBy: [post(`${C}/po/projects/{projectId}/pi-response`)],
  },

  // --- Box build -----------------------------------------------------------------------
  'boxbuild.requirements_submitted': {
    category: 'boxbuild',
    label: 'Box build requirements submitted',
    description: 'A customer submitted box build requirements for your review.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'boxbuild_review',
    emittedBy: [post(`${C}/boxbuild/projects/{projectId}/submit-requirements`)],
  },
  'boxbuild.section_approved': {
    category: 'boxbuild',
    label: 'Requirement section approved',
    description: 'The vendor approved one section of your requirements.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    emittedBy: [post(boxbuild('/sections/{sectionId}/approve'))],
  },
  'boxbuild.all_sections_approved': {
    category: 'boxbuild',
    label: 'All requirement sections approved',
    description: 'The vendor approved every section of your requirements.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    emittedBy: [post(boxbuild('/review/approve-all'))],
  },
  'boxbuild.section_rejected': {
    category: 'boxbuild',
    label: 'Requirement section rejected',
    description: 'The vendor rejected one section of your requirements.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    emittedBy: [post(boxbuild('/sections/{sectionId}/reject'))],
  },
  'boxbuild.section_changes_requested': {
    category: 'boxbuild',
    label: 'Changes requested on a section',
    description: 'The vendor asked for changes to one section of your requirements.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    emittedBy: [post(boxbuild('/sections/{sectionId}/request-changes'))],
  },
  'boxbuild.all_sections_sent_back': {
    category: 'boxbuild',
    label: 'All requirement sections sent back',
    description: 'The vendor sent every section of your requirements back for changes.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_review',
    emittedBy: [post(boxbuild('/review/send-all-back'))],
  },
  'boxbuild.stage_started': {
    category: 'boxbuild',
    label: 'Production stage started',
    description: 'The vendor started a production stage.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    emittedBy: [post(boxbuild('/production/stages/{stage}/start'))],
  },
  'boxbuild.stage_completed': {
    category: 'boxbuild',
    label: 'Production stage completed',
    description: 'The vendor completed a production stage.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    emittedBy: [post(boxbuild('/production/stages/{stage}/complete'))],
  },
  'boxbuild.stage_status_set': {
    category: 'boxbuild',
    label: 'Production stage status changed',
    description: 'The vendor changed the status of a production stage.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    emittedBy: [put(boxbuild('/production/stages/{stage}/status'))],
  },
  'boxbuild.rework_updated': {
    category: 'boxbuild',
    label: 'Rework ticket updated',
    description: 'The vendor updated a rework ticket on a unit.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'boxbuild_production',
    emittedBy: [patch(boxbuild('/production/rework/{ticketId}'))],
  },

  // --- RFQ ---------------------------------------------------------------------------
  'rfq.sent': {
    category: 'rfq',
    label: 'RFQ received',
    description: 'A customer shared a project with you for a quote.',
    ...quotedProject,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    emittedBy: [post(`${C}/rfq/projects/{projectId}/recipients`)],
  },

  // --- Component Sourcing --------------------------------------------------------
  'sourcing.project_received': {
    category: 'sourcing',
    label: 'New project to source',
    description:
      'A customer created a Component Sourcing project that was shared with you to source.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    emittedBy: SOURCING_MOUNTS.map((m) => post(`${C}/${m}/projects`)),
  },
  'sourcing.quote_drafted': {
    category: 'sourcing',
    label: 'Teammate priced a project',
    description: 'A teammate priced a project; it reaches the customer once forwarded.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    emittedBy: SOURCING_MOUNTS.map((m) => post(`${V}/${m}/projects/{projectId}/quotes`)),
  },
  'sourcing.quote_submitted': {
    category: 'sourcing',
    label: 'Quote received',
    description: 'A vendor sent a quote on your project.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    emittedBy: SOURCING_MOUNTS.map((m) =>
      put(`${V}/${m}/projects/{projectId}/quotes/selection`),
    ),
  },
  'sourcing.quote_withdrawn': {
    category: 'sourcing',
    label: 'Quote withdrawn',
    description: 'A vendor withdrew a quote it had sent on your project.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    emittedBy: SOURCING_MOUNTS.map((m) =>
      put(`${V}/${m}/projects/{projectId}/quotes/selection`),
    ),
  },
  'sourcing.quote_accepted': {
    category: 'sourcing',
    label: 'Quote accepted',
    description: 'The customer accepted your quote.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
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
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    emittedBy: [post(`${C}/assembly/projects`)],
  },
  'assembly.quote_drafted': {
    category: 'assembly',
    label: 'Teammate priced a project',
    description: 'A teammate priced a project; it reaches the customer once forwarded.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    emittedBy: [post(`${V}/assembly/projects/{projectId}/quotes`)],
  },
  'assembly.quote_submitted': {
    category: 'assembly',
    label: 'Quote received',
    description: 'A vendor sent a quote on your project.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    emittedBy: [put(`${V}/assembly/projects/{projectId}/quotes/selection`)],
  },
  'assembly.quote_withdrawn': {
    category: 'assembly',
    label: 'Quote withdrawn',
    description: 'A vendor withdrew a quote it had sent on your project.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    emittedBy: [put(`${V}/assembly/projects/{projectId}/quotes/selection`)],
  },
  'assembly.quote_accepted': {
    category: 'assembly',
    label: 'Quote accepted',
    description: 'The customer accepted your quote.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    emittedBy: [put(`${C}/assembly/projects/{projectId}/quotes/selection`)],
  },

  // --- PCB Fabrication -----------------------------------------------------------
  'fab.project_received': {
    category: 'fab',
    label: 'New project to source',
    description:
      'A customer created a PCB Fabrication project that was shared with you to source.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project',
    emittedBy: [post(`${C}/fab/projects`)],
  },
  'fab.quote_drafted': {
    category: 'fab',
    label: 'Teammate priced a project',
    description: 'A teammate priced a project; it reaches the customer once forwarded.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    emittedBy: [post(`${V}/fab/projects/{projectId}/quotes`)],
  },
  'fab.quote_submitted': {
    category: 'fab',
    label: 'Quote received',
    description: 'A vendor sent a quote on your project.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    emittedBy: [put(`${V}/fab/projects/{projectId}/quotes/selection`)],
  },
  'fab.quote_withdrawn': {
    category: 'fab',
    label: 'Quote withdrawn',
    description: 'A vendor withdrew a quote it had sent on your project.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'vendor',
    recipientPortals: ['customer'],
    targetKind: 'project_quotes',
    emittedBy: [put(`${V}/fab/projects/{projectId}/quotes/selection`)],
  },
  'fab.quote_accepted': {
    category: 'fab',
    label: 'Quote accepted',
    description: 'The customer accepted your quote.',
    ...unscoped,
    mandatory: false,
    actorPortal: 'customer',
    recipientPortals: ['vendor'],
    targetKind: 'project_quotes',
    emittedBy: [put(`${C}/fab/projects/{projectId}/quotes/selection`)],
  },
};
