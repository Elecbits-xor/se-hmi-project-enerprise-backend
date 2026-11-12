import type { EventOf, PaymentEventType, RuleEntry } from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { contextRule } from './define.js';

/**
 * Who hears about a captured payment, and about feedback sent to Elecbits. A payment reaches the
 * order's seller and the paying team (the catalogue's defaults add it); the verify call names no
 * seller, so the rule loads the order. Feedback goes to Elecbits, a normal vendor counterparty.
 */

export const paymentRules: { [T in PaymentEventType]: RuleEntry<EventOf<T>> } = {
  'payment.verified': contextRule({
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => reader.findOrderParties(payload.orderId),
    counterparties: (_event, ctx) => orgCounterparty(ctx.sellerOrg.id, 'vendor'),
    render: ({ payload: p }, ctx) => ({
      title: `Payment received for order ${ctx.orderNumber}`,
      body: `${ctx.customerOrg.name} paid ${p.currency} ${p.amount}.`,
      target: { kind: 'order', id: p.orderId },
      email: null,
    }),
  }),

  'submission.created': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: async ({ actor }, reader) => {
      const [elecbitsId, orgName] = await Promise.all([
        reader.findElecbitsOrgId(),
        reader.findOrgName(actor.orgId),
      ]);
      return elecbitsId ? { elecbitsId, orgName } : null;
    },
    counterparties: (_event, ctx) => orgCounterparty(ctx.elecbitsId, 'vendor'),
    render: ({ payload: p }, ctx) => ({
      title: `New feedback from ${ctx.orgName ?? 'an org'}`,
      body: 'Read it in the submissions inbox.',
      target: { kind: 'submission', id: p.submissionId },
      email: null,
    }),
  }),
};
