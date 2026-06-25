import 'dotenv/config';
import { readFileSync } from 'node:fs';

/**
 * Centralised, validated access to environment variables.
 * Everything that reads from `process.env` should go through here so the rest
 * of the codebase stays free of stringly-typed env lookups.
 */

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function bool(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

/**
 * Build a Postgres connection string. Prefer DATABASE_URL; otherwise assemble
 * one from the discrete PG* parts so RDS credentials can come from Secrets
 * Manager / SSM as individual values.
 */
function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;

  const host = required('PGHOST');
  const port = process.env.PGPORT ?? '5432';
  const database = required('PGDATABASE');
  const user = required('PGUSER');
  const password = required('PGPASSWORD');

  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(
    password,
  )}@${host}:${port}/${database}`;
}

/**
 * Build the `pg` SSL option. RDS requires TLS.
 *  - PGSSL=false            -> no SSL (local dev against a non-TLS Postgres).
 *  - PGSSL_CA set           -> verify against the RDS global CA bundle (correct).
 *  - PGSSL=true, no CA      -> encrypt but skip cert verification (quick trial only).
 *
 * Download the bundle once:
 *   curl -o certs/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
 */
type SslConfig = false | { rejectUnauthorized: boolean; ca?: string };

function resolveSsl(): SslConfig {
  if (!bool('PGSSL', false)) return false;

  const caPath = process.env.PGSSL_CA;
  if (caPath) {
    return { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8') };
  }
  return { rejectUnauthorized: false };
}

const nodeEnv = process.env.NODE_ENV ?? 'development';

export const env = {
  nodeEnv,
  isProduction: nodeEnv === 'production',
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: resolveDatabaseUrl(),
  ssl: resolveSsl(),
  // Pino level. Default: quieter in prod, chatty in dev.
  logLevel: process.env.LOG_LEVEL ?? (nodeEnv === 'production' ? 'info' : 'debug'),
} as const;

export type Env = typeof env;
