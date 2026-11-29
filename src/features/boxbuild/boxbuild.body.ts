import express, { type Request, type RequestHandler } from 'express';
import createError from 'http-errors';
import { env } from '../../config/env.js';
import { limitJsonShape } from '../../middleware/limitJsonShape.js';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import { resolveQuotingProject } from './boxbuild.quotes.service.js';

/**
 * The box build requests whose JSON body is larger than the global limit, and how each is read: a
 * costing sheet create or save carries a whole costed BOM (~200 KB with its sourcing notes), an
 * assembly SOP save a whole SOP with its photos inline (~260 KB), and a client report save a whole
 * BOM analysis (~200 KB for 222 lines with their approved MPNs and datasheet links).
 *
 * The global parser in app.ts skips exactly these requests (`isLargeBoxBuildBody`), and the
 * vendor router reads each only after authentication, membership, the permission check and
 * `sharedProjectGate`: parsed globally instead, anyone could make the server buffer and parse
 * megabytes before learning they may not call the route. Then its own parser applies its own
 * byte limit, and a shape limit refuses a body holding far more values than any real document
 * of its kind before validation sees it. Every other route keeps the global limit, the other
 * routes under these paths included.
 */

const PROJECT = '^/api/v1/vendor/orgs/[^/]+/boxbuild/projects/[^/]+';

// Method and path of each request the vendor router parses itself. Case-insensitive, as
// Express's own routing is, so the skip and the route agree on a path.
const LARGE_BODIES: readonly { method: string; path: RegExp }[] = [
  { method: 'POST', path: new RegExp(`${PROJECT}/costing-sheets/?$`, 'i') },
  { method: 'PUT', path: new RegExp(`${PROJECT}/costing-sheets/[^/]+/?$`, 'i') },
  { method: 'PUT', path: new RegExp(`${PROJECT}/assembly-sop/?$`, 'i') },
  { method: 'PUT', path: new RegExp(`${PROJECT}/client-reports/[^/]+/?$`, 'i') },
];

/** Whether this request's body is parsed by its route, after the gates, instead of globally. */
export const isLargeBoxBuildBody = (req: Request): boolean =>
  LARGE_BODIES.some((route) => route.method === req.method && route.path.test(req.path));

/**
 * The quote routes' RFQ-share gate, run before a large body is read: only a vendor holding a live
 * share of a box build project gets as far as uploading one — 404 when the project was never
 * shared with it or is not a box build, 403 when the relationship has ended, as the service would
 * answer. The service runs the same gate again for its own work.
 */
export const sharedProjectGate: RequestHandler = async (req, _res, next) => {
  if (!req.membership) throw createError(403, 'No vendor membership');
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  await resolveQuotingProject(
    {
      rfq: createRfqService({ repo: createRfqRepository(req.db) }),
      repo: createBoxBuildQuotesRepository(req.db),
    },
    projectId,
    req.membership.orgId,
  );
  next();
};

// Values and nesting a body may hold. A costing sheet at every list's maximum (1,000 BOM lines,
// 500 cost-down proposals, …) is ~36,000 values, so its limit refuses nothing the schema would
// accept. The Harmony ET6 SOP is ~3,500 values and a 200-step SOP of the same density ~13,000.
// Neither nests deeper than 7. A BOM analysis at every list's maximum (500 lines of 40 approved
// MPNs each) is ~120,000 values, and one of 222 lines ~12,000; both nest 7 deep.
const COSTING_SHAPE = { maxNodes: 40_000, maxDepth: 12 };
const ASSEMBLY_SOP_SHAPE = { maxNodes: 15_000, maxDepth: 12 };
const CLIENT_REPORT_SHAPE = { maxNodes: 150_000, maxDepth: 12 };
// Fixed rather than configured: the report schemas bound the document, and this is their ceiling.
const CLIENT_REPORT_BODY_LIMIT = '2mb';

export const costingSheetJson: RequestHandler[] = [
  express.json({ limit: env.costingBodyLimit }),
  limitJsonShape(COSTING_SHAPE),
];

export const assemblySopJson: RequestHandler[] = [
  express.json({ limit: env.assemblySopBodyLimit }),
  limitJsonShape(ASSEMBLY_SOP_SHAPE),
];

export const clientReportJson: RequestHandler[] = [
  express.json({ limit: CLIENT_REPORT_BODY_LIMIT }),
  limitJsonShape(CLIENT_REPORT_SHAPE),
];
