import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { cognitoAdminCreateConfirmedUser } from '../shared/cognito.js';
import { ELECBITS_ORG_SLUG } from '../shared/constants/constants.js';

/**
 * CLI: seed the platform's default vendor, **elecbits**, end to end.
 *   npm run db:seed-elecbits
 *
 * elecbits is looked up by its slug (`ELECBITS_ORG_SLUG`) for two things the platform can't work
 * without: the customer auto-connect at signup (every new customer org gets elecbits as a vendor)
 * and the author of API-fetched fab quotes. This seed makes elecbits real AND loginnable:
 *
 *   1. a Cognito user (the elecbits admin) — created confirmed, no invite email;
 *   2. the `organizations` row (slug = 'elecbits'), with `admin_portal_enabled` on — elecbits
 *      only, since it is the org the platform is operated from;
 *   3. the `users` row linked to that Cognito `sub`;
 *   4. BOTH owner `memberships` rows — customer and vendor — for the human who operates elecbits;
 *   5. the `vendor_profiles` row, verified, owned by the VENDOR membership.
 *
 * **Both faces, matching the other platform orgs.** This used to seed the vendor face alone, on
 * the grounds that elecbits' role is to sell. But elecbits also buys — it forwards work to GHP and
 * to the distributors, which is a customer-face action — and the console's consolidated screens
 * read the customer tree. A vendor-only elecbits makes those resolve against a membership that
 * does not exist, which reads as an empty list rather than as a missing face.
 *
 * **No `org_relationships` rows here, unlike `seed-dual-face-org.ts`.** That helper links its org
 * to elecbits in both directions; for elecbits itself both links would be elecbits-to-elecbits,
 * which the `org_relationships_no_self_link` check rejects outright
 * (`customer_org_id <> vendor_org_id`). The application makes the same exception —
 * `connectDefaultVendor` returns early when the customer org IS elecbits. Elecbits' own vendors
 * arrive from the other side, as each dual-face org seeds its reverse link.
 *
 * Requires `ELECBITS_ADMIN_EMAIL` / `ELECBITS_ADMIN_PASSWORD` in the environment (the admin login),
 * plus the Cognito admin creds the app already uses. Idempotent: the Cognito user and every row
 * upsert, so it's safe to re-run. Raw `pg` for the DB half, matching migrate.ts / seed-hsn.ts.
 */

const ELECBITS_NAME = 'Elecbits';
const ELECBITS_ADMIN_NAME = 'Elecbits Admin';

async function main(): Promise<void> {
  const email = env.elecbitsSeed.adminEmail;
  const password = env.elecbitsSeed.adminPassword;
  if (!email || !password) {
    throw new Error(
      'Set ELECBITS_ADMIN_EMAIL and ELECBITS_ADMIN_PASSWORD before running the elecbits seed',
    );
  }

  // 1. The Cognito identity first — an external call, kept OUTSIDE the DB transaction so a slow
  //    or failing Cognito can't hold a DB connection. Re-running reuses the existing user.
  const cognitoSub = await cognitoAdminCreateConfirmedUser({
    email,
    password,
    fullName: ELECBITS_ADMIN_NAME,
  });
  logger.info({ email }, 'Elecbits admin Cognito user ready');

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // All rows or none — a half-seeded elecbits (e.g. org without its verified profile) is an
    // eligible-vendor gap that's painful to diagnose later.
    await client.query('BEGIN');

    // 2. The org, keyed on its unique slug. DO UPDATE (not DO NOTHING) so RETURNING always yields
    //    the id whether the row is new or already present.
    //
    //    `admin_portal_enabled` is set here and ONLY here. The column is off by default and turned
    //    on per org by the platform, because it opens one front door over both of an org's faces —
    //    and elecbits is the org the platform operates from, the one that works both ends of every
    //    project. It is asserted on re-run rather than left alone, like `vendor_verified` below:
    //    for elecbits this is a platform invariant, not an operator preference. The other seeded
    //    orgs (seed-dual-face-org.ts) deliberately keep the default — they hold both faces too, but
    //    nobody runs the platform from them.
    //
    //    It grants no access by itself: the caller still needs both memberships, which step 4 is
    //    what finally gives elecbits.
    const { id: orgId } = (
      await client.query<{ id: string }>(
        `INSERT INTO organizations (name, slug, admin_portal_enabled)
           VALUES ($1, $2, true)
         ON CONFLICT (slug) DO UPDATE
           SET name = EXCLUDED.name, admin_portal_enabled = true, updated_at = now()
         RETURNING id`,
        [ELECBITS_NAME, ELECBITS_ORG_SLUG],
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
        [email, cognitoSub, ELECBITS_ADMIN_NAME],
      )
    ).rows[0];

    // 4. One owner membership per face. Unique on (user_id, org_id, portal_type), so the two
    //    rows cannot collide and a re-run re-asserts the role on each.
    const upsertOwnerMembership = async (
      portalType: 'customer' | 'vendor',
    ): Promise<string> =>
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

    // 5. The vendor profile — verified, owned by the VENDOR membership. Unique on org_id.
    //
    //    `verification_stage` is written alongside the boolean because the boolean is DERIVED from
    //    it — true exactly when the stage is `verified` (see db/schema/vendor.ts). Setting only the
    //    flag left elecbits at `not_submitted` while reading as verified, which is the one row in
    //    the database that contradicted its own schema; every org from seed-dual-face-org.ts
    //    already writes both.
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
        userId,
        customerMembershipId,
        vendorMembershipId,
        slug: ELECBITS_ORG_SLUG,
        email,
      },
      'Elecbits seeded (org + customer face + verified vendor face + admin login)',
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Elecbits seed failed');
  process.exit(1);
});
