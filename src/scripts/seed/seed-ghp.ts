import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { GHP_ORG_SLUG } from '../../shared/constants/constants.js';
import { seedDualFaceOrg } from './seed-dual-face-org.js';

/**
 * CLI: seed the **GHP** org (elecbits' assembly factory) with both a customer and a verified
 * vendor face.
 *   npm run db:seed-ghp
 *
 * Requires `GHP_ADMIN_EMAIL` / `GHP_ADMIN_PASSWORD` (the admin login). Idempotent — see
 * seed-dual-face-org.ts for exactly what is created.
 */
seedDualFaceOrg({
  orgName: 'GHP',
  orgSlug: GHP_ORG_SLUG,
  adminName: 'GHP Admin',
  adminEmail: env.ghpSeed.adminEmail,
  adminPassword: env.ghpSeed.adminPassword,
  envPrefix: 'GHP',
}).catch((err: unknown) => {
  logger.fatal({ err }, 'GHP seed failed');
  process.exit(1);
});
