import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { cognitoAdminCreateConfirmedUser } from '../../shared/cognito.js';
import { ELECBITS_ORG_SLUG } from '../../shared/constants/constants.js';

/**
 * Shared body of EVERY per-company account seed: elecbits, GHP, JLCPCB, Mouser and DigiKey.
 *
 * Seeds one org that holds BOTH faces, with a single admin login that owns each:
 *
 *   1. a Cognito user (the admin) — created confirmed, no invite email;
 *   2. the `organizations` row, keyed on its slug;
 *   3. the `users` row linked to that Cognito `sub`;
 *   4. a CUSTOMER-face `memberships` row (role owner), plus the elecbits default-vendor link
 *      every customer face gets at signup;
 *   5. a VENDOR-face `memberships` row (role owner), plus a `vendor_profiles` row marked verified
 *      so the vendor clears the KYC gate and can quote straight away, plus the reverse link that
 *      makes this org one of elecbits' own vendors.
 *
 * Owners bypass permission checks, so no permission groups are granted. Idempotent: the Cognito
 * user and every row upsert, so re-running is safe. Raw `pg` for the DB half, matching
 * migrate.ts.
 *
 * Elecbits used to have its own 173-line copy of all of this. The two things that justified the
 * copy are now options on the seed — `adminPortalEnabled`, and skipping the elecbits links when
 * the org being seeded IS elecbits — which leaves one body to fix when any of this is wrong,
 * rather than two that had already drifted once.
 */

export type DualFaceOrgSeed = {
  orgName: string;
  orgSlug: string;
  adminName: string;
  adminEmail: string | undefined;
  adminPassword: string | undefined;
  // Names the env vars in the fail-fast message, so the operator knows exactly what to set.
  envPrefix: string;
  /**
   * Opens ONE front door over both of the org's faces. Off by default and turned on per org by
   * the platform: it is for the org the platform is OPERATED from, which is elecbits and nothing
   * else. The other seeds hold both faces too, but nobody runs the platform from them.
   *
   * It grants no access by itself — the caller still needs both memberships, which this helper
   * creates either way.
   */
  adminPortalEnabled?: boolean;
};

export const seedDualFaceOrg = async (seed: DualFaceOrgSeed): Promise<void> => {
  const {
    orgName,
    orgSlug,
    adminName,
    adminEmail: email,
    adminPassword: password,
  } = seed;
  /*
   * Name only what is actually missing. "Set X and Y" when Y is already set sends the operator
   * to check a variable that was never the problem — and these two are usually set together, so
   * the one that is missing is the one that was mistyped.
   */
  if (!email || !password) {
    const missing = [
      email ? null : `${seed.envPrefix}_ADMIN_EMAIL`,
      password ? null : `${seed.envPrefix}_ADMIN_PASSWORD`,
    ].filter((name): name is string => name !== null);
    throw new Error(
      `Cannot seed ${orgName}: set ${missing.join(' and ')} in the environment. ` +
        `(The Cognito variables this also needs are checked by config/env.ts at import.)`,
    );
  }

  // 1. The Cognito identity first — an external call, kept OUTSIDE the DB transaction so a slow
  //    or failing Cognito can't hold a DB connection. Re-running reuses the existing user.
  const cognitoSub = await cognitoAdminCreateConfirmedUser({
    email,
    password,
    fullName: adminName,
  });
  logger.info({ orgSlug, email }, 'Admin Cognito user ready');

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // All rows or none — an org with one face but not the other is a half-seed that looks
    // like a working account until someone logs in through the missing portal.
    await client.query('BEGIN');

    // 2. The org. DO UPDATE (not DO NOTHING) so RETURNING always yields the id on re-run.
    //
    //    `admin_portal_enabled` is OR-ed rather than overwritten: a seed that does not ask for it
    //    must never turn OFF a flag the platform switched on for that org by hand, and a seed
    //    that does ask re-asserts it on every run. Passing false is therefore "I have no opinion",
    //    not "off" — which is the only reading that makes re-running any of these seeds safe.
    const { id: orgId } = (
      await client.query<{ id: string }>(
        `INSERT INTO organizations (name, slug, admin_portal_enabled)
           VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO UPDATE
           SET name = EXCLUDED.name,
               admin_portal_enabled = organizations.admin_portal_enabled
                                      OR EXCLUDED.admin_portal_enabled,
               updated_at = now()
         RETURNING id`,
        [orgName, orgSlug, seed.adminPortalEnabled === true],
      )
    ).rows[0];

    // 3. The user, keyed on email; keep its Cognito sub + name in sync on re-run.
    const { id: userId } = (
      await client.query<{ id: string }>(
        `INSERT INTO users (email, cognito_sub, full_name, email_verified_at)
           VALUES ($1, $2, $3, now())
         ON CONFLICT (email) DO UPDATE
           SET cognito_sub = EXCLUDED.cognito_sub, full_name = EXCLUDED.full_name, updated_at = now()
         RETURNING id`,
        [email, cognitoSub, adminName],
      )
    ).rows[0];

    // 4 + 5. One owner membership per face. Unique on (user_id, org_id, portal_type).
    const upsertOwnerMembership = async (portalType: 'customer' | 'vendor') =>
      (
        await client.query<{ id: string }>(
          `INSERT INTO memberships (user_id, org_id, portal_type, role)
             VALUES ($1, $2, $3, 'owner')
           ON CONFLICT (user_id, org_id, portal_type) DO UPDATE SET role = 'owner', updated_at = now()
           RETURNING id`,
          [userId, orgId, portalType],
        )
      ).rows[0].id;

    const customerMembershipId = await upsertOwnerMembership('customer');
    const vendorMembershipId = await upsertOwnerMembership('vendor');

    // Linked to elecbits in BOTH directions. Skipped (not failed) when elecbits isn't seeded yet.
    // DO NOTHING so a link someone has since removed stays removed.
    // Whether THIS run wrote the pair of links below — not merely whether elecbits exists.
    // Seeding elecbits itself finds its own id here and deliberately links nothing, so reporting
    // `Boolean(elecbitsId)` would claim links that were never written.
    const elecbitsId = (
      await client.query<{ id: string }>('SELECT id FROM organizations WHERE slug = $1', [
        ELECBITS_ORG_SLUG,
      ])
    ).rows[0]?.id;
    /*
     * Skipped when this org IS elecbits: both links would be elecbits-to-elecbits, which
     * `org_relationships_no_self_link` rejects outright (`customer_org_id <> vendor_org_id`).
     * The application makes the same exception — `connectDefaultVendor` returns early when the
     * customer org is elecbits. Elecbits' own vendors arrive from the other side, as each org
     * seeded here writes its reverse link.
     */
    if (elecbitsId && elecbitsId !== orgId) {
      const linkVendor = (customerOrgId: string, vendorOrgId: string) =>
        client.query(
          `INSERT INTO org_relationships (customer_org_id, vendor_org_id, status)
             VALUES ($1, $2, 'active')
           ON CONFLICT (customer_org_id, vendor_org_id) DO NOTHING`,
          [customerOrgId, vendorOrgId],
        );
      // The invariant connectDefaultVendor enforces in the app: every customer face has
      // elecbits as a vendor.
      await linkVendor(orgId, elecbitsId);
      // And this org as one of elecbits' OWN vendors, so elecbits' customer portal lists it and
      // can send it an RFQ — the share gate needs this active link plus the verified profile below.
      await linkVendor(elecbitsId, orgId);
    } else if (!elecbitsId) {
      logger.warn(
        { orgSlug },
        'elecbits not seeded; org created without its elecbits links in either direction',
      );
    }

    // The vendor profile — verified, owned by the vendor membership. Unique on org_id.
    // verification_stage is written with vendor_verified because the boolean is derived from it.
    await client.query(
      `INSERT INTO vendor_profiles
           (org_id, membership_id, vendor_verified, verification_stage, verified_at, verified_by_membership_id)
         VALUES ($1, $2, true, 'verified', now(), $2)
       ON CONFLICT (org_id) DO UPDATE
         SET membership_id = EXCLUDED.membership_id,
             vendor_verified = true,
             verification_stage = 'verified',
             verified_at = now(),
             verified_by_membership_id = EXCLUDED.verified_by_membership_id,
             updated_at = now()`,
      [orgId, vendorMembershipId],
    );

    await client.query('COMMIT');
    logger.info(
      {
        orgId,
        orgSlug,
        userId,
        email,
        customerMembershipId,
        vendorMembershipId,
        elecbitsLinked: elecbitsId !== undefined && elecbitsId !== orgId,
      },
      'Org seeded (customer + verified vendor face + admin login)',
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
};
