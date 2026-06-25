import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { db } from './db/index.js';

/**
 * Process entry point: verify the database is reachable, then start the HTTP
 * server. We connect up front (fail fast) rather than letting the pool connect
 * lazily on the first request — a misconfigured DB should stop the boot, not
 * surface as a 503 later.
 */
async function start() {
  // Force a real connection to RDS before accepting traffic.
  const ok = await db.healthcheck();
  if (!ok) throw new Error('healthcheck returned false');
  logger.info('database connected');

  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info({ port: env.port }, 'API listening');
  });

  // Drain HTTP connections, then the DB pool, on shutdown signals.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      logger.info({ signal }, 'shutting down');
      server.close(() => {
        void db.close().then(() => process.exit(0));
      });
    });
  }
}

start().catch(async (err) => {
  logger.fatal({ err }, 'startup failed — could not connect to the database');
  await db.close().catch(() => {});
  process.exit(1);
});
