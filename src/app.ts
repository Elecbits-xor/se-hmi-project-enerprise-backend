import 'express-async-errors'; // makes async route rejections reach errorHandler (Express 4)
import express, { type Express } from 'express';
import compression from 'compression';
import cors from 'cors';
import helmet from 'helmet';

import { env } from './config/env.js';
import { mountDocs } from './docs/swagger.js';
import { dbConnection } from './middleware/dbConnection.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { requestLogger } from './middleware/requestLogger.js';
import { isCostingSheetUpload } from './features/boxbuild/index.js';
import { paymentWebhookRoutes } from './features/payments/index.js';
import { healthRoutes } from './routes/health.js';
import { apiV1 } from './routes/index.js';

/**
 * Builds the Express application (no `listen` here — that lives in server.ts so
 * the app stays importable for tests). Middleware is registered in the order a
 * request flows through it; the error handler is registered last.
 */
export function createApp(): Express {
  const app = express();

  // Trust the ALB so `req.ip` / rate-limiting see the real client address.
  app.set('trust proxy', env.trustProxy);
  app.disable('x-powered-by');

  // --- Observability (first, so every request gets an id + a log line) ------
  app.use(requestLogger);

  // --- API docs (before helmet so Swagger UI's inline assets aren't CSP-blocked)
  mountDocs(app);

  // --- Security & transport -------------------------------------------------
  app.use(helmet());
  app.use(compression());
  app.use(
    cors({
      // Explicit allow-list in prod; reflect any origin in dev for convenience.
      origin: env.corsOrigins.length > 0 ? env.corsOrigins : !env.isProduction,
      credentials: true,
    }),
  );

  // Shared DB handle on every request (cheap; pool is lazy/persistent).
  app.use(dbConnection);

  // --- Probes (before rate-limiting so LB/health checks are never throttled) -
  app.use(healthRoutes);

  // Provider webhooks need the RAW body for HMAC verification, so they mount with their
  // own raw parser BEFORE the global JSON parser consumes (and re-serializes) the stream.
  app.use('/api/v1/webhooks', paymentWebhookRoutes);

  // A costing sheet create or save carries a whole costed BOM (~200 KB), past the global limit,
  // so the vendor router parses those two with a larger limit — after authentication, so an
  // anonymous client cannot make the server buffer it. Everything else is parsed here.
  const json = express.json({ limit: env.bodyLimit });
  app.use((req, res, next) =>
    isCostingSheetUpload(req) ? next() : json(req, res, next),
  );

  // --- Feature routers ------------------------------------------------------
  app.use('/api/v1', apiV1);

  // --- Fallbacks (must be last) ---------------------------------------------
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
