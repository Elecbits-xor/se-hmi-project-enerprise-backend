import type { ChatEventType, EventOf, RuleEntry } from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { contextRule } from './define.js';

/**
 * Who hears about a project chat message, and what they're told: the org on the other side of
 * the thread. Its participants are its members who have posted in the thread — the people in
 * that conversation — once the strategy keeps only those on that side's face. The message body
 * is never copied into the notification; the chat is where it is read.
 */

export const chatRules: { [T in ChatEventType]: RuleEntry<EventOf<T>> } = {
  'chat.message_sent': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: async ({ payload, actor }, reader) => {
      const [parties, posters] = await Promise.all([
        reader.findProjectParties({ projectId: payload.projectId, orgId: actor.orgId }),
        reader.listThreadPosters(payload.threadId),
      ]);
      return parties ? { ...parties, posters } : null;
    },
    // A vendor's message names no customer org; it goes to the project's own customer.
    counterparties: ({ payload }, ctx) =>
      orgCounterparty(payload.toOrgId ?? ctx.customerOrg.id, payload.toPortal),
    participants: (_event, ctx) => ({ counterparty: ctx.posters }),
    render: ({ payload: p }, ctx) => ({
      title: `${ctx.org?.name ?? 'Someone'} sent a message on ${ctx.projectName}`,
      body: 'Open the project chat to read it and reply.',
      target: { kind: 'project_chat', id: p.threadId, projectId: p.projectId },
      email: null,
    }),
  }),
};
