import type { ContextRule, Rule, RuleEntry, RuleFlags } from '../notifications.types.js';

/**
 * How a domain's rules enter the registry. Each helper seals the rule's context type inside
 * `prepare`, so rules that load different contexts — or none — share one total map without a
 * cast, and the processor runs every one of them the same way.
 */

const flagsOf = (rule: RuleFlags): RuleFlags => ({
  notificationType: rule.notificationType,
  hasHyperlink: rule.hasHyperlink,
});

/** A rule that needs nothing beyond the event's payload. */
export const plainRule = <E>(rule: Rule<E>): RuleEntry<E> => ({
  ...flagsOf(rule),
  prepare: async (event) => ({
    counterparties: rule.counterparties(event, undefined),
    participants: rule.participants?.(event, undefined) ?? {},
    subject: rule.subject?.(event, undefined) ?? null,
    render: () => rule.render(event, undefined),
  }),
});

/** A rule that loads its context first; an event whose record is gone prepares to nothing. */
export const contextRule = <E, C>(rule: ContextRule<E, C>): RuleEntry<E> => ({
  ...flagsOf(rule),
  prepare: async (event, reader) => {
    const ctx = await rule.load(event, reader);
    if (ctx === null) return null;
    return {
      counterparties: rule.counterparties(event, ctx),
      participants: rule.participants?.(event, ctx) ?? {},
      subject: rule.subject?.(event, ctx) ?? null,
      render: () => rule.render(event, ctx),
    };
  },
});
