import express, { type Request } from 'express';
import { env } from '../../config/env.js';

/**
 * The box build requests whose JSON body is larger than the global limit, and their parsers: a
 * costing sheet create or save carries a whole costed BOM (~200 KB with its sourcing notes), and
 * an assembly SOP save a whole SOP with its photos inline (~260 KB).
 *
 * The global parser in app.ts skips exactly these requests (`isLargeBoxBuildBody`), and the
 * vendor router parses each with its own parser AFTER authentication, membership and the
 * permission check. Parsed globally instead, an anonymous client could make the server buffer
 * and parse megabytes before learning it may not call the route. Every other route keeps the
 * global limit, the other routes under these paths included.
 */

const PROJECT = '^/api/v1/vendor/orgs/[^/]+/boxbuild/projects/[^/]+';

// Method and path of each request the vendor router parses itself. Case-insensitive, as
// Express's own routing is, so the skip and the route agree on a path.
const LARGE_BODIES: readonly { method: string; path: RegExp }[] = [
  { method: 'POST', path: new RegExp(`${PROJECT}/costing-sheets/?$`, 'i') },
  { method: 'PUT', path: new RegExp(`${PROJECT}/costing-sheets/[^/]+/?$`, 'i') },
  { method: 'PUT', path: new RegExp(`${PROJECT}/assembly-sop/?$`, 'i') },
];

/** Whether this request's body is parsed by its route, after the gates, instead of globally. */
export const isLargeBoxBuildBody = (req: Request): boolean =>
  LARGE_BODIES.some((route) => route.method === req.method && route.path.test(req.path));

export const costingSheetJson = express.json({ limit: env.costingBodyLimit });

export const assemblySopJson = express.json({ limit: env.assemblySopBodyLimit });
