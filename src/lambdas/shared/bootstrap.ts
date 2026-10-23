import { createDbClient } from '../../db/client.js';

/**
 * What every Lambda handler shares, built once per container at cold start and reused by every
 * warm invocation.
 *
 * Its own DbClient rather than `src/db/index.ts`: that is the API's 20-connection pool, while a
 * Lambda handles one batch at a time and runs as many parallel copies — so each copy holds one
 * connection, and the event source's maximum concurrency is what bounds the total.
 */
export const db = createDbClient({ max: 1 });

export { logger } from '../../config/logger.js';
