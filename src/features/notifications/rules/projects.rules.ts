import type { TimelineProjectType } from '../../../shared/constants/constants.js';
import { PERMISSIONS } from '../../../shared/constants/permissions.js';
import { emailLayout } from '../notifications.email.js';
import type {
  ContextReader,
  EventOf,
  NotificationTarget,
  ProjectContext,
  ProjectEventType,
  RuleEntry,
} from '../notifications.types.js';
import { contextRule } from './define.js';

/**
 * Who hears about each sourcing / assembly / fabrication action, and what they're told
 * (docs/43). Quotes go to the other side — the customer when a vendor submits or withdraws, the
 * vendor when the customer accepts — and a draft goes to the vendor's own forwarders, who decide
 * what reaches the customer. Each is gated by the permission that side's own quote pages use,
 * picked by project type, so a notification never points at a page the reader can't open.
 *
 * Email is opt-in: only a quote arriving and a quote being accepted email — the two steps the
 * other side has to act on. An RFQ is already emailed by `notifyRfqSent`, so `rfq.sent` stays
 * in-app rather than mailing the same vendor twice.
 */

// The permission set each type's quote routes check, so the key follows the project.
const QUOTE = {
  component_sourcing: PERMISSIONS.SOURCING_QUOTE,
  pcb_assembly: PERMISSIONS.ASSEMBLY_QUOTE,
  pcb_fabrication: PERMISSIONS.FAB_QUOTE,
} as const;

const TYPE_LABELS: Record<TimelineProjectType, string> = {
  component_sourcing: 'Component Sourcing',
  pcb_assembly: 'PCB Assembly',
  pcb_fabrication: 'PCB Fabrication',
};

const projectTarget = (projectId: string): NotificationTarget => ({
  kind: 'project',
  id: projectId,
  projectId,
});
const quotesTarget = (projectId: string): NotificationTarget => ({
  kind: 'project_quotes',
  id: projectId,
  projectId,
});

const vendorName = (ctx: ProjectContext): string => ctx.vendorOrg?.name ?? 'A vendor';

const lines = (count: number): string => `${count} line${count === 1 ? '' : 's'}`;

/** "a quote for X" for a whole-project quote, "quotes for N lines of X" for a sourcing BOM. */
const quoteFor = (lineCount: number | null, projectName: string): string =>
  lineCount === null
    ? `a quote for ${projectName}`
    : `quotes for ${lines(lineCount)} of ${projectName}`;

const loadContext = (
  payload: { projectId: string; vendorOrgId?: string; selectionIds?: string[] },
  reader: ContextReader,
) =>
  reader.findProjectContext({
    projectId: payload.projectId,
    vendorOrgId: payload.vendorOrgId ?? null,
    selectionIds: payload.selectionIds ?? [],
  });

/** Holders of the type's quote-view key on the customer's own face. */
const customerQuoteViewers = (ctx: ProjectContext) => [
  {
    kind: 'permission' as const,
    orgId: ctx.customerOrg.id,
    portalType: 'customer' as const,
    key: QUOTE[ctx.projectType].VIEW,
  },
];

export const projectRules: { [T in ProjectEventType]: RuleEntry<EventOf<T>> } = {
  'rfq.sent': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    recipients: ({ payload }) => [
      {
        kind: 'permission',
        orgId: payload.vendorOrgId,
        portalType: 'vendor',
        key: PERMISSIONS.RFQ.VIEW,
      },
    ],
    render: ({ payload: p }, ctx) => ({
      title: `${ctx.customerOrg.name} sent you an RFQ for ${ctx.projectName}`,
      body: 'Review the project and send your quote.',
      target: projectTarget(p.projectId),
      email: null,
    }),
  }),

  // Every new project is shared with the sourcing vendor in the creating transaction, so at this
  // point its RFQ recipients are exactly that vendor.
  'project.received': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    recipients: ({ payload }) => [
      { kind: 'rfqRecipients', projectId: payload.projectId, key: PERMISSIONS.RFQ.VIEW },
    ],
    render: ({ payload: p }, ctx) => ({
      title:
        `New ${TYPE_LABELS[ctx.projectType]} project from ${ctx.customerOrg.name}: ` +
        ctx.projectName,
      body: 'It has been shared with you to source.',
      target: projectTarget(p.projectId),
      email: null,
    }),
  }),

  // To the quoting org's own forwarders: a draft reaches the customer only once one of them
  // forwards it.
  'quote.drafted': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    recipients: ({ payload }, ctx) => [
      {
        kind: 'permission',
        orgId: payload.vendorOrgId,
        portalType: 'vendor',
        key: QUOTE[ctx.projectType].FORWARD,
      },
    ],
    render: ({ payload: p }, ctx) => ({
      title:
        p.lineCount === null
          ? `A teammate quoted ${ctx.projectName}`
          : `A teammate priced ${lines(p.lineCount)} of ${ctx.projectName}`,
      body: `Review it and forward it to ${ctx.customerOrg.name}.`,
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  'quote.submitted': contextRule({
    sendEmail: true,
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    recipients: (_event, ctx) => customerQuoteViewers(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} sent ${quoteFor(p.lineCount, ctx.projectName)}`,
      body: 'Compare it with the other quotes and accept the one you want.',
      target: quotesTarget(p.projectId),
      email: emailLayout({
        subject: `New quote for ${ctx.projectName} from ${vendorName(ctx)}`,
        lines: [`${vendorName(ctx)} has sent ${quoteFor(p.lineCount, ctx.projectName)}.`],
        action: "open the project's Quotes tab to compare and accept it",
      }),
    }),
  }),

  'quote.withdrawn': contextRule({
    notificationType: 'warning',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    recipients: (_event, ctx) => customerQuoteViewers(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} withdrew ${quoteFor(p.lineCount, ctx.projectName)}`,
      body: 'It no longer appears among the quotes you can accept.',
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  // A sourcing accept can take lines from several vendors; each hears about its own acceptance.
  'quote.accepted': contextRule({
    sendEmail: true,
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    recipients: (_event, ctx) =>
      ctx.acceptedVendorOrgs.map((vendor) => ({
        kind: 'permission' as const,
        orgId: vendor.id,
        portalType: 'vendor' as const,
        key: QUOTE[ctx.projectType].VIEW,
      })),
    render: ({ payload: p }, ctx) => ({
      title: `${ctx.customerOrg.name} accepted your quote for ${ctx.projectName}`,
      body: 'They will raise a purchase order next.',
      target: quotesTarget(p.projectId),
      email: emailLayout({
        subject: `Your quote for ${ctx.projectName} was accepted by ${ctx.customerOrg.name}`,
        lines: [
          `${ctx.customerOrg.name} has accepted your quote for ${ctx.projectName}.`,
          'They will raise a purchase order next.',
        ],
        action: 'open the project to follow it',
      }),
    }),
  }),
};
