import { emailLayout } from '../notifications.email.js';
import type { EventOf, RuleEntry, SourcingEventType } from '../notifications.types.js';
import { rfqCounterparties } from './counterparty.js';
import { contextRule } from './define.js';
import {
  acceptedVendorCounterparties,
  acceptedVendorParticipants,
  customerCounterparty,
  customerParticipants,
  draftParticipants,
  lines,
  loadProjectContext,
  projectTarget,
  quotesTarget,
  vendorName,
} from './project.helpers.js';

/**
 * Who hears about each component sourcing action, and what they're told (docs/43). Quotes go to the other
 * side — the customer when a vendor submits or withdraws, the vendor when the customer accepts —
 * and a draft goes to the vendor's own org, which decides what reaches the customer. The rule
 * names the org; which of its members hear it is the event's recipient strategies' choice.
 *
 * Email works exactly like the inbox: every event emails unless the platform or the org switches
 * email off. Where a rule has no email of its own, the processor sends its title and body.
 */

export const sourcingRules: { [T in SourcingEventType]: RuleEntry<EventOf<T>> } = {
  // Every new project is shared with the sourcing vendor in the creating transaction, so at this
  // point its RFQ recipients are exactly that vendor.
  'sourcing.project_received': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    counterparties: ({ payload }) => rfqCounterparties(payload.projectId),
    render: ({ payload: p }, ctx) => ({
      title: `New Component Sourcing project from ${ctx.customerOrg.name}: ${ctx.projectName}`,
      body: 'It has been shared with you to source.',
      target: projectTarget(p.projectId),
      email: null,
    }),
  }),

  'sourcing.quote_drafted': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    // No counterparty: a draft stays inside the quoting vendor, reached by the myOrg strategies.
    counterparties: () => [],
    participants: (_event, ctx) => draftParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `A teammate priced ${lines(p.lineCount)} of ${ctx.projectName}`,
      body: `Review it and forward it to ${ctx.customerOrg.name}.`,
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  'sourcing.quote_submitted': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    counterparties: (_event, ctx) => customerCounterparty(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} sent quotes for ${lines(p.lineCount)} of ${ctx.projectName}`,
      body: 'Compare them with the other quotes and accept the ones you want.',
      target: quotesTarget(p.projectId),
      email: emailLayout({
        subject: `New quotes for ${ctx.projectName} from ${vendorName(ctx)}`,
        lines: [
          `${vendorName(ctx)} has sent quotes for ${lines(p.lineCount)} of ${ctx.projectName}.`,
        ],
        action: "open the project's Quotes tab to compare and accept them",
      }),
    }),
  }),

  'sourcing.quote_withdrawn': contextRule({
    notificationType: 'warning',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadProjectContext(payload, reader),
    counterparties: (_event, ctx) => customerCounterparty(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} withdrew quotes for ${lines(p.lineCount)} of ${ctx.projectName}`,
      body: 'They no longer appear among the quotes you can accept.',
      target: quotesTarget(p.projectId),
      email: null,
    }),
  }),

  // An accept can take lines from several vendors; each hears about its own acceptance.
  'sourcing.quote_accepted': contextRule({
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
