import pg from 'pg';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { cognitoAdminCreateConfirmedUser } from '../../shared/cognito.js';
import { ELECBITS_ORG_SLUG } from '../../shared/constants/constants.js';

/**
 * Shared body of the per-company account seeds (seed-jlcpcb / seed-mouser / seed-digikey).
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
 * seed-elecbits.ts / migrate.ts.
 */

export type DualFaceOrgSeed = {
  orgName: string;
  orgSlug: string;
  adminName: string;
  adminEmail: string | undefined;
  adminPassword: string | undefined;
  // Names the env vars in the fail-fast message, so the operator knows exactly what to set.
  envPrefix: string;
};

export const seedDualFaceOrg = async (seed: DualFaceOrgSeed): Promise<void> => {
  const {
    orgName,
    orgSlug,
    adminName,
    adminEmail: email,
    adminPassword: password,
  } = seed;
  if (!email || !password) {
    throw new Error(
      `Set ${seed.envPrefix}_ADMIN_EMAIL and ${seed.envPrefix}_ADMIN_PASSWORD before running the ${orgName} seed`,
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
    const { id: orgId } = (
      await client.query<{ id: string }>(
        `INSERT INTO organizations (name, slug)
           VALUES ($1, $2)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
         RETURNING id`,
        [orgName, orgSlug],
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
    const elecbitsId = (
      await client.query<{ id: string }>('SELECT id FROM organizations WHERE slug = $1', [
        ELECBITS_ORG_SLUG,
      ])
    ).rows[0]?.id;
    if (elecbitsId) {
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
    } else {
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
        elecbitsLinked: Boolean(elecbitsId),
      },
      'Org seeded (customer + verified vendor face + admin login + elecbits links)',
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
};
