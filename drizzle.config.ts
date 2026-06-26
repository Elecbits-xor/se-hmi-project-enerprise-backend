import { defineConfig } from 'drizzle-kit';
import { env } from './src/config/env.js';

/**
 * drizzle-kit config — used ONLY for Drizzle Studio (the table browser):
 *   npm run db:studio
 *
 * Connection comes from the app's centralised config (src/config/env.ts), so
 * Studio uses exactly the same database + TLS/CA settings as the API.
 *
 * NOTE: drizzle-kit only applies a separate `ssl` option with the discrete
 * host/port/user/... form — it ignores `ssl` when given a single `url`. RDS
 * rejects unencrypted connections, so we split env.databaseUrl into parts here.
 *
 * Migrations are hand-written SQL in ./migrations and are the source of truth.
 * Do NOT run `drizzle-kit generate` / `push`. `out` is intentionally omitted.
 */
const url = new URL(env.databaseUrl);

export default defineConfig({
  schema: './src/db/schema/index.ts',
  dialect: 'postgresql',
  dbCredentials: {
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    ssl: env.ssl,
  },
});