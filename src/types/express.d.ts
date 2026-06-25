import type { DbClient } from '../db/client.js';

/**
 * Augments Express's Request with the per-request database handle attached by
 * the dbConnection middleware. Controllers/repositories read `req.db` rather
 * than importing the singleton directly — that's the seam where request-scoped
 * concerns (transactions, org context) hook in later.
 */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      db: DbClient;
    }
  }
}

export {};
