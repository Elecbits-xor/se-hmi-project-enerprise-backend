import express, { type Request } from 'express';
import { env } from '../../config/env.js';

/**
 * The JSON body of a costing sheet create or save — the two requests that carry a whole costed
 * BOM (~200 KB with its sourcing notes), past the global body limit.
 *
 * The global parser in app.ts skips exactly these requests (`isCostingSheetUpload`), and the
 * vendor router parses them with `costingSheetJson` AFTER authentication, membership and the
 * permission check. Parsed globally instead, an anonymous client could make the server buffer
 * and parse megabytes before learning it may not call the route. Every other costing route keeps
 * the global limit.
 */

const SHEETS = '^/api/v1/vendor/orgs/[^/]+/boxbuild/projects/[^/]+/costing-sheets';
// Case-insensitive, as Express's own routing is, so the skip and the route agree on a path.
const CREATE_PATH = new RegExp(`${SHEETS}/?$`, 'i');
const SAVE_PATH = new RegExp(`${SHEETS}/[^/]+/?$`, 'i');

/** Whether this request is a sheet create (POST) or save (PUT), parsed by the route instead. */
export const isCostingSheetUpload = (req: Request): boolean =>
  (req.method === 'POST' && CREATE_PATH.test(req.path)) ||
  (req.method === 'PUT' && SAVE_PATH.test(req.path));

export const costingSheetJson = express.json({ limit: env.costingBodyLimit });
