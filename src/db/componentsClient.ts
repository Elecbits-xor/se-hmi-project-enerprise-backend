import createError from 'http-errors';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * Read-only seam to the external components catalog — a SEPARATE Postgres (the
 * jlcparts dataset, ~7M rows, on EC2) that is NOT part of this app's schema or
 * migrations. It therefore lives behind its own small pool rather than the main
 * DbClient/Drizzle. Only the MPN repository uses it, and only with parameterized
 * SQL. Optional: every call throws 503 until PG_ENABLED is set.
 */
export interface ComponentsDb {
  /** Run a parameterized read query and return the rows. */
  query<T>(text: string, params?: unknown[]): Promise<T[]>;
  /** Pre-validated, double-quoted, schema-qualified table name for interpolation. */
  readonly table: string;
}

// Schema/table come from env (trusted ops config, not client input), but we still
// whitelist them as plain identifiers before interpolating — defence in depth.
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const quoteIdent = (name: string): string => {
  if (!IDENT.test(name)) {
    throw new Error(`Unsafe SQL identifier in components DB config: "${name}"`);
  }
  return `"${name}"`;
};

let pool: pg.Pool | undefined;
let client: ComponentsDb | undefined;

/**
 * Lazily build (and cache) the components DB client. Throws 503 when the feature
 * is disabled and 500 when it's enabled but not fully configured, so a missing
 * catalog surfaces as a clear error on the lookup route rather than at boot.
 */
export const getComponentsDb = (): ComponentsDb => {
  if (client) return client;

  const cfg = env.componentsDb;
  if (!cfg.enabled) {
    throw createError(503, 'Component lookup is not configured', {
      code: 'COMPONENTS_DB_DISABLED',
    });
  }
  if (!cfg.host || !cfg.user || !cfg.password || !cfg.database) {
    throw createError(500, 'Components DB is enabled but not fully configured', {
      code: 'COMPONENTS_DB_MISCONFIGURED',
    });
  }

  const p = new pg.Pool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    // TODO: Cleartext connection to external DB — credentials and query data sent unencrypted.
    // ssl: false is hardcoded for a pool that carries PG_PASSWORD and query params to an external EC2-hosted Postgres. If this traffic isn't confined to a fully trusted private network (VPC peering, private subnet), this exposes credentials and catalog data to network-level interception. At minimum this should be configurable via env rather than hardcoded, so it can be enabled if/when the network path isn't fully trusted.
    ssl: false, // external scraper DB on EC2, no TLS
    max: 5, // modest: a read-only lookup, not the primary DB
    connectionTimeoutMillis: 8_000,
    idleTimeoutMillis: 30_000,
    // Bound any single lookup so a pathological query can't pin a connection.
    statement_timeout: 15_000,
    query_timeout: 15_000,
  });

  // Log the first physical connection (the pool connects lazily on the first
  // lookup, not at boot). Guarded so we log once, not per pooled connection.
  let connectionLogged = false;
  p.on('connect', () => {
    if (connectionLogged) return;
    connectionLogged = true;
    logger.info(
      { host: cfg.host, port: cfg.port, database: cfg.database },
      'Components DB connected',
    );
  });

  // A pool 'error' on an idle client would otherwise crash the process.
  p.on('error', (err) => {
    logger.error({ err }, 'Components DB pool error');
    pool = undefined;
    client = undefined;
  });

  pool = p;
  client = {
    table: `${quoteIdent(cfg.schema)}.${quoteIdent(cfg.table)}`,
    query: async <T>(text: string, params: unknown[] = []): Promise<T[]> => {
      const res = await p.query(text, params);
      return res.rows as T[];
    },
  };
  return client;
};

/** Close the components pool on shutdown (no-op if it was never opened). */
export const closeComponentsDb = async (): Promise<void> => {
  if (pool) {
    await pool.end();
    logger.info('Components DB disconnected');
    pool = undefined;
    client = undefined;
  }
};
