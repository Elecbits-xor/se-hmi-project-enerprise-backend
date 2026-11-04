import type {
  EventOf,
  NotificationEventType,
  RuleEntry,
} from '../notifications.types.js';
import { boxbuildRules } from './boxbuild.rules.js';
import { chatRules } from './chat.rules.js';
import { documentRules } from './documents.rules.js';
import { poPiRules } from './po-pi.rules.js';
import { assemblyRules } from './assembly.rules.js';
import { fabRules } from './fab.rules.js';
import { rfqRules } from './rfq.rules.js';
import { sourcingRules } from './sourcing.rules.js';
import { termsRules } from './terms.rules.js';

/**
 * Every event type's rule, one spread per domain. Typed as a total map over the catalogue, so an
 * event added to `events/` without a rule here fails to compile — nothing can be emitted that the
 * processor doesn't know how to handle.
 */
export const rules: { [T in NotificationEventType]: RuleEntry<EventOf<T>> } = {
  ...poPiRules,
  ...boxbuildRules,
  ...rfqRules,
  ...sourcingRules,
  ...assemblyRules,
  ...fabRules,
  ...termsRules,
  ...chatRules,
  ...documentRules,
};
