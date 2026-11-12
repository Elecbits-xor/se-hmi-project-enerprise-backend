import type { PortalType } from '../../../shared/constants/constants.js';
import type { Counterparty } from '../notifications.types.js';

/**
 * How a rule names the org(s) on the other side of the actor. Which members of them — or of the
 * actor's own org — hear about it is the event's recipient strategies' choice
 * (`notifications.recipients.ts`), never the rule's.
 */

/** One org's face. */
export const orgCounterparty = (
  orgId: string,
  portalType: PortalType,
): Counterparty[] => [{ kind: 'org', orgId, portalType }];

/** Every vendor the project's RFQ still reaches, on its vendor face. */
export const rfqCounterparties = (projectId: string): Counterparty[] => [
  { kind: 'rfqRecipients', projectId },
];
