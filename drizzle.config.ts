import { defineConfig } from 'drizzle-kit';
import { env } from './src/config/env.js';

/**
 * drizzle-kit config — drives migrations and Drizzle Studio:
 *   npm run db:generate   # generate a migration from the schema
 *   npm run db:migrate    # apply pending migrations
 *   npm run db:studio     # browse tables
 *
 * The schema in src/db/schema is the source of truth; drizzle-kit generates the
 * SQL in ./migrations from it. Connection comes from the app's centralised
 * config (src/config/env.ts), so every command uses the same database + TLS/CA
 * settings as the API.
 *
 * NOTE: drizzle-kit only applies a separate `ssl` option with the discrete
 * host/port/user/... form — it ignores `ssl` when given a single `url`. RDS
 * rejects unencrypted connections, so we split env.databaseUrl into parts here.
 */
const url = new URL(env.databaseUrl);

export default defineConfig({
  schema: './src/db/schema/index.ts',
  out: './migrations',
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
