import type { EventOf, NotificationEventType } from '../events/index.js';
import { poPiRules } from './po-pi.rules.js';
import type { Rule } from './types.js';

/**
 * Every event type's rule, one spread per domain. Typed as a total map over the catalogue, so an
 * event added to `events/` without a rule here fails to compile — nothing can be emitted that the
 * processor doesn't know how to handle.
 */
export const rules: { [T in NotificationEventType]: Rule<EventOf<T>> } = {
  ...poPiRules,
};

export type {
  NotificationTarget,
  RecipientSpec,
  RenderedNotification,
  Rule,
} from './types.js';
