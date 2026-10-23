import type { DbClient } from '../../db/client.js';
import type { PortalType, RoleName } from '../constants/constants.js';

/**
 * The authenticated caller — set by `authenticate` after verifying the Cognito
 * access token and mapping its `sub` to our `users` row.
 */
export interface AuthContext {
  userId: string;
  cognitoSub: string;
  email: string;
}

/**
 * The caller's role within a specific org *on a specific portal* — set by
 * `loadMembership`. Authorization reads from here, never from the token, so neither
 * the role nor the portal can be spoofed. The portal is part of the membership's
 * identity: the same human can hold a different role on each face of one org.
 *
 * `role` is a free-text LABEL and grants nothing; `isOwner` is the only capability the
 * role string carries, resolved once here so no caller re-implements the comparison.
 */
export interface MembershipContext {
  membershipId: string;
  orgId: string;
  portalType: PortalType;
  role: RoleName;
  isOwner: boolean;
  /*
   * The caller's own name, for documents that record WHO acted. Null where the user has never
   * set one — the only case where a caller may fall back to something derived from the email.
   */
  userName: string | null;
  /*
   * Set only when an admin console request acts FOR a customer (`actForCustomer`): the caller's
   * own org. `orgId` is then the customer's, so everything downstream reads and writes there,
   * while `membershipId` stays the caller's own for permissions. Anything it creates records no
   * creator — see `creatorMembershipId`.
   */
  actingFromOrgId?: string;
}

/**
 * Per-request handles attached by middleware:
 *  - `db`         : the DbClient (dbConnection).
 *  - `auth`       : the authenticated caller (authenticate). Present only after
 *    `authenticate` has run — optional here, guaranteed by the route's chain.
 *  - `portalType` : the portal tree this request arrived through (withPortal) —
 *    set from the route mount, never from anything the client sends.
 *  - `membership` : the caller's org + portal + role (loadMembership).
 *  - `permissions`: the caller's resolved permission keys, memoised for the request by
 *    `checkPermission` so several gates (or a controller re-reading them) cost one query.
 *    A Set, because every consumer asks "does it contain this key".
 *  - `faceMemberships`: on the admin tree only, the caller's memberships in `:orgId` on each
 *    org face that holds the route's permission (loadFaceMemberships). The admin console acts
 *    for both faces at once, so it carries a set where the portal trees carry one membership.
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      db: DbClient;
      auth?: AuthContext;
      portalType?: PortalType;
      membership?: MembershipContext;
      permissions?: ReadonlySet<string>;
      faceMemberships?: readonly MembershipContext[];
    }
  }
}

/**
 * Options to customize individual AWS Bedrock converse calls.
 * Used by the `converse` helper to override default model parameters on a per-call basis,
 * such as lowering `maxTokens` to reduce latency for shorter or parallelized LLM tasks.
 */
export type ConverseOptions = {
  maxTokens?: number;
};
