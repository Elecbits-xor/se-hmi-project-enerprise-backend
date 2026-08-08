import type { DbClient } from '../../db/client.js';
import { createBomUploadHandler } from '../bom/bom.upload.js';
import { createGerberUploadHandler } from '../gerber/gerber.upload.js';
import { createPnpUploadHandler } from '../pnp/pnp.upload.js';
import type { UploadType } from './upload.config.js';
import type { UploadHandler, UploadHandlerFactory } from './upload.types.js';

/**
 * Type-specific handlers, keyed by upload type. Config lives in upload.config.ts;
 * this maps a type to the code that processes/persists it.
 *
 * Partial on purpose: a "store-only" type (S3 only, no dedicated table) has a
 * config entry but NO handler here — the pipeline just stores it and returns the
 * key/location.
 */
const HANDLERS: Partial<Record<UploadType, UploadHandlerFactory>> = {
  bom: createBomUploadHandler,
  gerber: createGerberUploadHandler,
  pnp: createPnpUploadHandler,
};

export const resolveHandler = (
  fileType: UploadType,
  db: DbClient,
): UploadHandler | undefined => HANDLERS[fileType]?.(db);
