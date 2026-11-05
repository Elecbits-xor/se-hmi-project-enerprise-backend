import { emailLayout } from '../notifications.email.js';
import type { AssemblyEventType, EventOf, RuleEntry } from '../notifications.types.js';
import { rfqCounterparties } from './counterparty.js';
import { contextRule } from './define.js';
import {
  acceptedVendorCounterparties,
  acceptedVendorParticipants,
  customerCounterparty,
  customerParticipants,
  draftParticipants,
  loadProjectContext,
  projectTarget,
  quotesTarget,
  vendorName,
} from './project.helpers.js';

/**
 * Who hears about each PCB assembly action, and what they're told (docs/43). Quotes go to the other
 * side — the customer when a vendor submits or withdraws, the vendor when the customer accepts —
 * and a draft goes to the vendor's own org, which decides what reaches the customer. The rule
 * names the org; which of its members hear it is the event's recipient strategies' choice.
 *
 * Email works exactly like the inbox: every event emails unless the platform or the org switches
 * email off. Where a rule has no email of its own, the processor sends its title and body.
 */

export const assemblyRules: { [T in AssemblyEventType]: RuleEntry<EventOf<T>> } = {
  // Every new project is shared with the sourcing vendor in the creating transaction, so at this
  // point its RFQ recipients are exactly that vendor.
  'assembly.project_received': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    counterparties: ({ payload }) => rfqCounterparties(payload.projectId),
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
    // No counterparty: a draft stays inside the quoting vendor, reached by the myOrg strategies.
    counterparties: () => [],
    participants: (_event, ctx) => draftParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `A teammate quoted ${ctx.projectName}`,
      body: `Review it and forward it to ${ctx.customerOrg.name}.`,
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  'assembly.quote_submitted': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    counterparties: (_event, ctx) => customerCounterparty(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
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
    counterparties: (_event, ctx) => customerCounterparty(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} withdrew its quote for ${ctx.projectName}`,
      body: 'It no longer appears among the quotes you can accept.',
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  'assembly.quote_accepted': contextRule({
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    counterparties: (_event, ctx) => acceptedVendorCounterparties(ctx),
    participants: (_event, ctx) => acceptedVendorParticipants(ctx),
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
