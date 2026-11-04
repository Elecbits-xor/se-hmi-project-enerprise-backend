import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { JLCPCB_ORG_SLUG } from '../../shared/constants/constants.js';
import { seedDualFaceOrg } from './seed-dual-face-org.js';

/**
 * CLI: seed the **JLCPCB** org with both a customer and a verified vendor face.
 *   npm run db:seed-jlcpcb
 *
 * Requires `JLCPCB_ADMIN_EMAIL` / `JLCPCB_ADMIN_PASSWORD` (the admin login). Idempotent — see
 * seed-dual-face-org.ts for exactly what is created.
 */
seedDualFaceOrg({
  orgName: 'JLCPCB',
  orgSlug: JLCPCB_ORG_SLUG,
  adminName: 'JLCPCB Admin',
  adminEmail: env.jlcpcbSeed.adminEmail,
  adminPassword: env.jlcpcbSeed.adminPassword,
  envPrefix: 'JLCPCB',
}).catch((err: unknown) => {
  logger.fatal({ err }, 'JLCPCB seed failed');
  process.exit(1);
});
