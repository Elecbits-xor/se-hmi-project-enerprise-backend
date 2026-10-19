import type { PortalType } from '../../../shared/constants/constants.js';
import type { PermissionKey } from '../../../shared/constants/permissions.js';
import type { EmailContent } from '../notifications.email.js';

/**
 * The shape of a notification rule. A rule only DESCRIBES who should hear about an event and
 * what they're told; it never touches the database. The processor resolves the descriptions into
 * memberships, drops the actor, and writes the rows — so rules stay small, pure and testable,
 * and the one expensive lookup is written once.
 */

/** Who to notify, as a description the processor resolves. */
export type RecipientSpec =
  /** Every active member of the org's face holding `key` — the owner always included. */
  | { kind: 'permission'; orgId: string; portalType: PortalType; key: PermissionKey }
  /** One named membership, e.g. the person who issued the PO. */
  | { kind: 'membership'; membershipId: string };

/** Where a notification leads — a semantic pointer the frontend maps to the viewer's own portal
 *  route, never a URL (the same record lives at different paths per portal). */
export interface NotificationTarget {
  kind: string;
  id: string;
  projectId?: string;
}

export interface RenderedNotification {
  title: string;
  body: string;
  target: NotificationTarget;
  /** null = in-app only. */
  email: EmailContent | null;
}

export interface Rule<E> {
  recipients: (event: E) => RecipientSpec[];
  render: (event: E) => RenderedNotification;
}
