import type { EventOf, RfqEventType, RuleEntry } from '../notifications.types.js';
import { orgAudience } from './audience.js';
import { contextRule } from './define.js';

/**
 * Who hears about an RFQ, and what they're told: the vendor it was shared with — which of its
 * members is the recipient policy's choice. Like every event it also emails; `notifyRfqSent`
 * still sends its own RFQ email too, so until one of the two is retired the vendor's owner gets
 * both.
 */

export const rfqRules: { [T in RfqEventType]: RuleEntry<EventOf<T>> } = {
  'rfq.sent': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) =>
      reader.findProjectContext({
        projectId: payload.projectId,
        vendorOrgId: payload.vendorOrgId,
        selectionIds: [],
      }),
    recipients: ({ payload }) => orgAudience(payload.vendorOrgId, 'vendor'),
    render: ({ payload: p }, ctx) => ({
      title: `${ctx.customerOrg.name} sent you an RFQ for ${ctx.projectName}`,
      body: 'Review the project and send your quote.',
      target: { kind: 'project', id: p.projectId, projectId: p.projectId },
      email: null,
    }),
  }),
};
