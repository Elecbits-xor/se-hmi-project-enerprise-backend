import express, { type Express, type Request, type Response } from 'express';
import { dbConnection } from './middleware/dbConnection.js';
import { requestLogger } from './middleware/requestLogger.js';

/**
 * Builds the Express application (no `listen` here — that lives in server.ts so
 * the app stays importable for tests). Global middleware is registered in the
 * order a request flows through it; routers get mounted on top as features land.
 */
export function createApp(): Express {
  const app = express();

  // --- Global middleware -----------------------------------------------------
  app.disable('x-powered-by');
  app.use(requestLogger); // request id + per-request logging (req.log)
  app.use(express.json());
  app.use(dbConnection); // attaches req.db

  // --- Health check ----------------------------------------------------------
  app.get('/health', async (req: Request, res: Response) => {
    try {
      const ok = await req.db.healthcheck();
      res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', db: ok });
    } catch {
      res.status(503).json({ status: 'degraded', db: false });
    }
  });

  // --- Feature routers go here -----------------------------------------------
  // app.use('/api/v1/orgs', orgRouter);

  // --- Fallbacks -------------------------------------------------------------
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  return app;
}
