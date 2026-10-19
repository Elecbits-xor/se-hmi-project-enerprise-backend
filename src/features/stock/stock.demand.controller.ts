import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { getObjectBuffer } from '../../shared/s3.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { createBomFileReader } from './stock.demand.bom-reader.js';
import { buildToBuyWorkbook } from './stock.demand.export.js';
import {
  createStockDemandRepository,
  type DemandScope,
} from './stock.demand.repository.js';
import type { DemandOverviewQuery } from './stock.demand.schema.js';
import { createStockDemandService } from './stock.demand.service.js';
import { createStockRepository } from './stock.repository.js';

/**
 * Composition root: both repositories over the request-scoped DB, gated by the RFQ service, and
 * box build BOMs read back from storage.
 */
const service = (req: Request) =>
  createStockDemandService({
    demandRepo: createStockDemandRepository(req.db),
    stockRepo: createStockRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
    readBomFile: createBomFileReader({ fetchObject: getObjectBuffer, log: req.log }),
  });

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** A file-name-safe version of a project name: letters, digits and single hyphens. */
const fileSlug = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'project';

/** The project id in the path, checked before it reaches a query. */
const projectIdOf = (req: Request): string => {
  const { projectId } = req.params;
  if (!isUuid(projectId)) throw createError(400, 'Invalid project id');
  return projectId;
};

/** Read one project's demand and answer with it. Shared by both trees; only the scope differs. */
const sendProjectDemand = async (req: Request, res: Response, scope: DemandScope) => {
  const projectId = projectIdOf(req);
  const demand = await service(req).getProjectDemand({ scope, projectId });

  const { summary } = demand;
  req.log.info(
    {
      scope: scope.kind,
      orgId: req.membership?.orgId,
      projectId,
      projectType: demand.projectType,
      lineCount: summary.lineCount,
      notStockedCount: summary.notStockedCount,
      coveragePercent: summary.coveragePercent,
      unreadFileCount: demand.unreadFiles.length,
    },
    'stock demand read',
  );
  res.json(demand);
};

/** Build one project's "to buy" workbook and send it as a download. */
const sendToBuy = async (req: Request, res: Response, scope: DemandScope) => {
  const projectId = projectIdOf(req);
  const toBuy = await service(req).getToBuy({ scope, projectId });
  const generatedAt = new Date();
  const file = await buildToBuyWorkbook({ ...toBuy, generatedAt });
  const filename = `${fileSlug(toBuy.projectName)}-to-buy-${generatedAt.toISOString().slice(0, 10)}.xlsx`;

  req.log.info(
    {
      scope: scope.kind,
      orgId: req.membership?.orgId,
      projectId,
      lineCount: toBuy.lines.length,
    },
    'to-buy list exported',
  );
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', file.length);
  res.end(file);
};

/** HTTP layer for stock demand, mounted on the vendor tree at /vendor/orgs/:orgId/stock/demand. */
export const stockDemandController = {
  /** Every shared project's coverage, and the combined buy list across them. */
  getOverview: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');
    const query = res.locals.query as DemandOverviewQuery;

    const overview = await service(req).getOverview({
      vendorOrgId: req.membership.orgId,
      query,
    });

    req.log.info(
      {
        vendorOrgId: req.membership.orgId,
        statuses: query.status,
        projectCount: overview.totals.projectCount,
        partsToBuyCount: overview.totals.partsToBuyCount,
        coveragePercent: overview.totals.coveragePercent,
      },
      'stock demand overview read',
    );
    res.json(overview);
  },

  /** One shared project's "to buy" list as an .xlsx download. */
  exportToBuy: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');
    await sendToBuy(req, res, { kind: 'shared', vendorOrgId: req.membership.orgId });
  },

  /** One shared project's requirement, line by line, against the vendor's stock. */
  getProjectDemand: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');
    await sendProjectDemand(req, res, {
      kind: 'shared',
      vendorOrgId: req.membership.orgId,
    });
  },
};

/**
 * HTTP layer for an org's check of its OWN projects against its own stock, mounted on the
 * customer tree at /customer/orgs/:orgId/stock/demand. The admin console reaches the org's own
 * projects through this tree too.
 */
export const ownedStockDemandController = {
  /** One of the org's projects, line by line, against its own stock. */
  getProjectDemand: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No customer membership');
    await sendProjectDemand(req, res, { kind: 'owned', orgId: req.membership.orgId });
  },

  /** That project's "to buy" list as an .xlsx download. */
  exportToBuy: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No customer membership');
    await sendToBuy(req, res, { kind: 'owned', orgId: req.membership.orgId });
  },
};
