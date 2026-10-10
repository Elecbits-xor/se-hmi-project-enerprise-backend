import { SIGN_IN_PORTALS } from '../../shared/constants/constants.js';
import type { SignInPortal } from '../../shared/constants/constants.js';
import type { EmailMembershipRow } from './auth.repository.js';
import type { EmailLookupOrg, EmailLookupResult } from './auth.types.js';

/**
 * Row -> response DTO mappers for auth. Pure, no I/O.
 */

/**
 * Groups an email's membership rows into one entry per org. Relies on the
 * repository's ordering: orgs come out in the order they first appear and portals
 * keep their enum order within each org. `portalTypes` is the distinct union across
 * all orgs, re-sorted by the enum so it doesn't depend on which org came first.
 */
export const toEmailLookupResult = (
  email: string,
  rows: EmailMembershipRow[],
): EmailLookupResult => {
  const orgsById = new Map<string, EmailLookupOrg>();
  for (const row of rows) {
    let org = orgsById.get(row.orgId);
    if (!org) {
      org = {
        orgId: row.orgId,
        name: row.orgName,
        slug: row.orgSlug,
        adminPortalEnabled: row.adminPortalEnabled,
        portals: [],
      };
      orgsById.set(row.orgId, org);
    }
    org.portals.push({ portalType: row.portalType, role: row.role });
  }

  const held = new Set<SignInPortal>(rows.map((row) => row.portalType));
  // `admin` is not a membership face: an org switches it on and everyone already in that org
  // may use it, so it is derived from the flag rather than read off a row. Added to the same
  // list because the question this endpoint answers is "which doors does this address open",
  // and the admin door is one of them.
  if (rows.some((row) => row.adminPortalEnabled)) held.add('admin');

  return {
    email,
    portalTypes: SIGN_IN_PORTALS.filter((portal) => held.has(portal)),
    organizations: [...orgsById.values()],
  };
};
