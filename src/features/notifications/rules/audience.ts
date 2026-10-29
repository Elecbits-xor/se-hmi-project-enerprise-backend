import type { PortalType } from '../../../shared/constants/constants.js';
import type { Audience } from '../notifications.types.js';

/**
 * How a rule names who an event is for. A rule picks the org's face; which of its members hear
 * it is the recipient policy's choice (`notifications.recipients.ts`), never the rule's.
 */

/** One org's face. */
export const orgAudience = (orgId: string, portalType: PortalType): Audience[] => [
  { kind: 'org', orgId, portalType },
];

/** Every vendor the project's RFQ still reaches, on its vendor face. */
export const rfqAudience = (projectId: string): Audience[] => [
  { kind: 'rfqRecipients', projectId },
];
