import type { EventOf, RuleEntry, TermsEventType } from '../notifications.types.js';
import { plainRule } from './define.js';

/**
 * Who hears about new terms, and what they're told: the org's own team — terms are internal
 * until they are printed on a PO or PI. No counterparty, so only the myOrg strategies reach
 * anyone.
 */

const USED_ON = { purchase: 'purchase orders', sales: 'proforma invoices' } as const;

export const termsRules: { [T in TermsEventType]: RuleEntry<EventOf<T>> } = {
  'terms.created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `New ${p.kind} terms: ${p.title}`,
      body: `They can now be used on ${USED_ON[p.kind]}.`,
      target: { kind: 'org_terms', id: p.termsId },
      email: null,
    }),
  }),
};
