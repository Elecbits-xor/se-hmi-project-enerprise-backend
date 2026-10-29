import { PERMISSIONS } from '../../../shared/constants/permissions.js';
import { emailLayout } from '../notifications.email.js';
import type { AssemblyEventType, EventOf, RuleEntry } from '../notifications.types.js';
import { contextRule } from './define.js';
import {
  acceptedVendorHolders,
  customerHolders,
  loadProjectContext,
  projectTarget,
  quotesTarget,
  vendorHolders,
  vendorName,
} from './project.helpers.js';

/**
 * Who hears about each PCB assembly action, and what they're told (docs/43). Quotes go to the
 * other side — the customer when a vendor submits or withdraws, the vendor when the customer
 * accepts — and a draft goes to the vendor's own forwarders, who decide what reaches the
 * customer. Each is gated by the assembly permission that side's own pages use.
 *
 * Email is opt-in: only a quote arriving and a quote being accepted email — the two steps the
 * other side has to act on.
 */

export const assemblyRules: { [T in AssemblyEventType]: RuleEntry<EventOf<T>> } = {
  // Every new project is shared with the sourcing vendor in the creating transaction, so at this
  // point its RFQ recipients are exactly that vendor.
  'assembly.project_received': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    recipients: ({ payload }) => [
      { kind: 'rfqRecipients', projectId: payload.projectId, key: PERMISSIONS.RFQ.VIEW },
    ],
    render: ({ payload: p }, ctx) => ({
      title: `New PCB Assembly project from ${ctx.customerOrg.name}: ${ctx.projectName}`,
      body: 'It has been shared with you to source.',
      target: projectTarget(p.projectId),
      email: null,
    }),
  }),

  'assembly.quote_drafted': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    recipients: ({ payload }) =>
      vendorHolders(payload.vendorOrgId, PERMISSIONS.ASSEMBLY_QUOTE.FORWARD),
    render: ({ payload: p }, ctx) => ({
      title: `A teammate quoted ${ctx.projectName}`,
      body: `Review it and forward it to ${ctx.customerOrg.name}.`,
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  'assembly.quote_submitted': contextRule({
    sendEmail: true,
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    recipients: (_event, ctx) => customerHolders(ctx, PERMISSIONS.ASSEMBLY_QUOTE.VIEW),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} sent a quote for ${ctx.projectName}`,
      body: 'Compare it with the other quotes and accept the one you want.',
      target: quotesTarget(p.projectId),
      email: emailLayout({
        subject: `New quote for ${ctx.projectName} from ${vendorName(ctx)}`,
        lines: [`${vendorName(ctx)} has sent a quote for ${ctx.projectName}.`],
        action: "open the project's Quotes tab to compare and accept it",
      }),
    }),
  }),

  'assembly.quote_withdrawn': contextRule({
    notificationType: 'warning',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    recipients: (_event, ctx) => customerHolders(ctx, PERMISSIONS.ASSEMBLY_QUOTE.VIEW),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} withdrew its quote for ${ctx.projectName}`,
      body: 'It no longer appears among the quotes you can accept.',
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  'assembly.quote_accepted': contextRule({
    sendEmail: true,
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    recipients: (_event, ctx) =>
      acceptedVendorHolders(ctx, PERMISSIONS.ASSEMBLY_QUOTE.VIEW),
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
