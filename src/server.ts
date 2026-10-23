import type { Server } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { closeComponentsDb } from './db/componentsClient.js';
import { closePdfRenderer } from './shared/pdf/render.js';
import { db } from './db/index.js';
import { createEnrichmentWorker } from './features/sourcing/sourcing.enrichment.worker.js';
import { getConfiguredProviders } from './features/sourcing/providers/index.js';
import { createFxRateCron } from './cron/fxRate.cron.js';
import { createReservationExpiryCron } from './cron/reservationExpiry.cron.js';
import { registerCron, startCrons, stopCrons } from './cron/index.js';
import { createReconciliationWorker } from './features/payments/payment.reconciliation.worker.js';
import { registerWorker, startWorkers, stopWorkers } from './workers/index.js';

/**
 * Process entry point: verify the database is reachable, then start the HTTP
 * server. We connect up front (fail fast) rather than letting the pool connect
 * lazily on the first request — a misconfigured DB should stop the boot, not
 * surface as a 503 later.
 */

// Give in-flight work this long to finish on shutdown before we force-exit.
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Keep-alive must outlive the ALB idle timeout (default 60s) or the LB can
// reuse a socket the server just closed → intermittent 502s. headersTimeout
// must be a touch higher than keepAliveTimeout.
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS = 66_000;
const REQUEST_TIMEOUT_MS = 60_000;

async function start(): Promise<void> {
  // Force a real connection to the database before accepting traffic.
  const ok = await db.healthcheck();

  if (!ok) {
    throw new Error(
      'Database healthcheck failed: Unable to establish a connection to the database.',
    );
  }

  try {
    const dbUrl = new URL(env.databaseUrl);
    logger.info(
      { host: dbUrl.hostname, database: dbUrl.pathname.replace(/^\//, '') },
      'Database connection established successfully',
    );
  } catch {
    logger.info('Database connection established successfully');
  }

  const app = createApp();

  const server: Server = app.listen(env.port, () => {
    logger.info(
      { port: env.port },
      `Server started successfully at http://localhost:${env.port}`,
    );
  });

  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;

  // A listen-time failure (e.g. EADDRINUSE) is an event, not a rejection —
  // catch it here so it doesn't become an unhandled error with no clean log.
  server.on('error', (err) => {
    logger.fatal({ err }, 'HTTP server error');
    process.exit(1);
  });

  // Component-enrichment worker (drains bom_line_items). Skip it when no distributor keys
  // are set so lines stay `pending` for later rather than being marked no_source; it starts
  // once keys are configured and we restart.
  if (getConfiguredProviders().length > 0) {
    registerWorker(createEnrichmentWorker(db));
  } else {
    logger.warn(
      'Component enrichment worker not started: no distributor API keys configured',
    );
  }

  // Payment-reconciliation sweep (re-checks stuck payments, expires unpaid orders). Its tick
  // self-skips when payments aren't configured, so it's safe to always register.
  registerWorker(createReconciliationWorker(db));

  startWorkers();

  // Scheduled jobs — work that runs at a TIME rather than on a poll loop: the nightly USD -> INR
  // refresh (23:45 IST), and the release of stock reservations past their hold date (00:05 IST).
  registerCron(createFxRateCron(db));
  registerCron(createReservationExpiryCron(db));
  startCrons();

  registerShutdown(server);
}

/** Drain HTTP connections, then the DB pool, on shutdown signals. */
function registerShutdown(server: Server): void {
  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return; // ignore repeated SIGTERM/SIGINT
    shuttingDown = true;
    logger.info({ signal }, 'Initiating graceful shutdown of HTTP server');

    // Hard cap: if draining stalls, exit anyway so the orchestrator isn't left
    // to SIGKILL us mid-write.
    const force = setTimeout(() => {
      logger.error(
        { signal, shutdownTimeout: SHUTDOWN_TIMEOUT_MS },
        'Forced shutdown after timeout',
      );
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);

    force.unref();

    server.close(async (err) => {
      if (err) logger.error({ err }, 'Error closing HTTP server');
      // Stop workers before the pool: they use the DB, so drain in-flight ticks
      // while the connection is still open.
      try {
        await stopWorkers();
      } catch (workerErr) {
        logger.error({ err: workerErr }, 'Error stopping workers');
      }
      // Scheduled jobs hold timers, so they keep the event loop alive until torn down.
      try {
        await stopCrons();
      } catch (cronErr) {
        logger.error({ err: cronErr }, 'Error stopping cron jobs');
      }
      try {
        await db.close();
        logger.info('Database pool closed successfully');
      } catch (closeErr) {
        logger.error({ err: closeErr }, 'Error closing database pool');
      }
      try {
        await closeComponentsDb();
        logger.info('Component database pool closed successfully');
      } catch (closeErr) {
        logger.error({ err: closeErr }, 'Error closing components DB pool');
      }
      // The PDF renderer holds a Chromium process of its own, outside the event loop, so a
      // redeploy that skipped this would leave one behind per restart.
      try {
        await closePdfRenderer();
      } catch (closeErr) {
        logger.error({ err: closeErr }, 'Error closing the pdf renderer');
      }
      clearTimeout(force);
      logger.info('Graceful shutdown completed – HTTP server closed, DB pool released');
      process.exit(err ? 1 : 0);
    });
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, shutdown);
  }
}

// --- Last-resort process guards ---------------------------------------------
// By the time these fire the process is in an unknown state; log and exit so a
// supervisor restarts us with a clean slate rather than limping along.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

start().catch(async (err) => {
  logger.fatal({ err }, 'Application startup failed');
  await db.close().catch(() => {});
  process.exit(1);
});
