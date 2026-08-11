import type { DbClient } from '../../db/client.js';
import type { PortalType, Role } from '../constants/constants.js';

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
 */
export interface MembershipContext {
  membershipId: string;
  orgId: string;
  portalType: PortalType;
  role: Role;
}

/**
 * Per-request handles attached by middleware:
 *  - `db`         : the DbClient (dbConnection).
 *  - `auth`       : the authenticated caller (authenticate). Present only after
 *    `authenticate` has run — optional here, guaranteed by the route's chain.
 *  - `portalType` : the portal tree this request arrived through (withPortal) —
 *    set from the route mount, never from anything the client sends.
 *  - `membership` : the caller's org + portal + role (loadMembership).
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      db: DbClient;
      auth?: AuthContext;
      portalType?: PortalType;
      membership?: MembershipContext;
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
