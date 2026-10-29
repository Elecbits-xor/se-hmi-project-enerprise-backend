import type { EventOf, RfqEventType, RuleEntry } from '../notifications.types.js';
import { orgAudience } from './audience.js';
import { contextRule } from './define.js';

/**
 * Who hears about an RFQ, and what they're told: the vendor it was shared with — which of its
 * members is the recipient policy's choice. In-app only — `notifyRfqSent` already emails the
 * vendor's owner, so mailing here would send the same vendor two emails for one share.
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
