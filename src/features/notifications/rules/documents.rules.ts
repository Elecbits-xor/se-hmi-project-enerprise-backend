import type { DocumentEventType, EventOf, RuleEntry } from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { contextRule } from './define.js';

/**
 * Who hears about a shared document, and what they're told: each org the share added, on the
 * face it was shared with. The file name is never shown — a name can itself give away what a
 * project is doing; the project's documents tab is where it is opened.
 */

export const documentRules: { [T in DocumentEventType]: RuleEntry<EventOf<T>> } = {
  'document.shared': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload, actor }, reader) =>
      reader.findProjectParties({ projectId: payload.projectId, orgId: actor.orgId }),
    counterparties: ({ payload }) =>
      payload.audiences.flatMap((a) => orgCounterparty(a.orgId, a.portalType)),
    render: ({ payload: p }, ctx) => ({
      title: `${ctx.org?.name ?? 'Someone'} shared a document on ${ctx.projectName}`,
      body: "Open the project's documents to see it.",
      target: { kind: 'project_documents', id: p.documentId, projectId: p.projectId },
      email: null,
    }),
  }),
};
