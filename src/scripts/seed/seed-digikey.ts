import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { DIGIKEY_ORG_SLUG } from '../../shared/constants/constants.js';
import { seedDualFaceOrg } from './seed-dual-face-org.js';

/**
 * CLI: seed the **DigiKey** org with both a customer and a verified vendor face.
 *   npm run db:seed-digikey
 *
 * Requires `DIGIKEY_ADMIN_EMAIL` / `DIGIKEY_ADMIN_PASSWORD` (the admin login). Idempotent — see
 * seed-dual-face-org.ts for exactly what is created.
 */
seedDualFaceOrg({
  orgName: 'DigiKey',
  orgSlug: DIGIKEY_ORG_SLUG,
  adminName: 'DigiKey Admin',
  adminEmail: env.digikeySeed.adminEmail,
  adminPassword: env.digikeySeed.adminPassword,
  envPrefix: 'DIGIKEY',
}).catch((err: unknown) => {
  logger.fatal({ err }, 'DigiKey seed failed');
  process.exit(1);
});
