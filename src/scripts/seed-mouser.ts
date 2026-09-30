import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { seedDualFaceOrg } from './lib/seed-dual-face-org.js';

/**
 * CLI: seed the **Mouser** org with both a customer and a verified vendor face.
 *   npm run db:seed-mouser
 *
 * Requires `MOUSER_ADMIN_EMAIL` / `MOUSER_ADMIN_PASSWORD` (the admin login). Idempotent — see
 * lib/seed-dual-face-org.ts for exactly what is created.
 */
seedDualFaceOrg({
  orgName: 'Mouser',
  orgSlug: 'mouser',
  adminName: 'Mouser Admin',
  adminEmail: env.mouserSeed.adminEmail,
  adminPassword: env.mouserSeed.adminPassword,
  envPrefix: 'MOUSER',
}).catch((err: unknown) => {
  logger.fatal({ err }, 'Mouser seed failed');
  process.exit(1);
});
