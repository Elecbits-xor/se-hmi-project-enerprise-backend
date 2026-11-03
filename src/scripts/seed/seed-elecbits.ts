import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ELECBITS_ORG_SLUG } from '../../shared/constants/constants.js';
import { seedDualFaceOrg } from './seed-dual-face-org.js';

/**
 * CLI: seed the platform's default vendor, **elecbits**, end to end.
 *   npm run db:seed-elecbits
 *
 * Requires `ELECBITS_ADMIN_EMAIL` / `ELECBITS_ADMIN_PASSWORD` (the admin login). Idempotent —
 * see seed-dual-face-org.ts for exactly what is created.
 *
 * elecbits is looked up by its slug for two things the platform cannot work without: the customer
 * auto-connect at signup (every new customer org gets elecbits as a vendor) and the author of
 * API-fetched fab quotes.
 *
 * **Both faces, like every other seeded org.** This once seeded the vendor face alone, on the
 * grounds that elecbits' role is to sell. But elecbits also buys — it forwards work to GHP and to
 * the distributors, which is a customer-face action — and the console's consolidated screens read
 * the customer tree. A vendor-only elecbits makes those resolve against a membership that does not
 * exist, which reads as an empty list rather than as a missing face.
 *
 * **Two things set elecbits apart, and both are handled by the helper rather than here:**
 *
 *   `adminPortalEnabled` is elecbits only. It opens one front door over both of an org's faces,
 *   and elecbits is the org the platform is operated from — the one that works both ends of every
 *   project. The helper OR-s the flag rather than overwriting it, so re-running any OTHER seed
 *   can never switch it back off for an org the platform enabled by hand.
 *
 *   No `org_relationships` rows. For elecbits both links would be elecbits-to-elecbits, which
 *   `org_relationships_no_self_link` rejects; the helper skips them when the org it is seeding IS
 *   elecbits. Elecbits' own vendors arrive from the other side, as each dual-face org seeds its
 *   reverse link.
 */
seedDualFaceOrg({
  orgName: 'Elecbits',
  orgSlug: ELECBITS_ORG_SLUG,
  adminName: 'Elecbits Admin',
  adminEmail: env.elecbitsSeed.adminEmail,
  adminPassword: env.elecbitsSeed.adminPassword,
  envPrefix: 'ELECBITS',
  adminPortalEnabled: true,
}).catch((err: unknown) => {
  logger.fatal({ err }, 'Elecbits seed failed');
  process.exit(1);
});
