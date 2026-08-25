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
 *   2. the `organizations` row (slug = 'elecbits');
 *   3. the `users` row linked to that Cognito `sub`;
 *   4. a VENDOR-face `memberships` row (role owner) — the human who operates elecbits;
 *   5. the `vendor_profiles` row, `vendor_verified = true` (KYC gate), owned by that membership.
 *
 * Only the vendor face is seeded — elecbits' role is a vendor (default vendor + API-quote author).
 * Add a customer/platform face separately if elecbits also needs to buy or run god-mode.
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
    const { id: orgId } = (
      await client.query<{ id: string }>(
        `INSERT INTO organizations (name, slug)
           VALUES ($1, $2)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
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

    // 4. The VENDOR-face membership (owner). Unique on (user_id, org_id, portal_type).
    const { id: membershipId } = (
      await client.query<{ id: string }>(
        `INSERT INTO memberships (user_id, org_id, portal_type, role)
           VALUES ($1, $2, 'vendor', 'owner')
         ON CONFLICT (user_id, org_id, portal_type) DO UPDATE SET role = 'owner', updated_at = now()
         RETURNING id`,
        [userId, orgId],
      )
    ).rows[0];

    // 5. The vendor profile — verified, owned by the membership above. Unique on org_id.
    await client.query(
      `INSERT INTO vendor_profiles (org_id, membership_id, vendor_verified, verified_at, verified_by_membership_id)
         VALUES ($1, $2, true, now(), $2)
       ON CONFLICT (org_id) DO UPDATE
         SET membership_id = EXCLUDED.membership_id,
             vendor_verified = true,
             verified_at = now(),
             verified_by_membership_id = EXCLUDED.verified_by_membership_id,
             updated_at = now()`,
      [orgId, membershipId],
    );

    await client.query('COMMIT');
    logger.info(
      { orgId, userId, membershipId, slug: ELECBITS_ORG_SLUG, email },
      'Elecbits seeded (org + verified vendor face + admin login)',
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
