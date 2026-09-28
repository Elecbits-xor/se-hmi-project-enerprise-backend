import type { Request, Response } from 'express';
import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { createRfqRepository } from '../rfq/rfq.repository.js';
import { createRfqService } from '../rfq/rfq.service.js';
import { buildToBuyWorkbook } from './stock.demand.export.js';
import { createStockDemandRepository } from './stock.demand.repository.js';
import type { DemandOverviewQuery } from './stock.demand.schema.js';
import { createStockDemandService } from './stock.demand.service.js';
import { createStockRepository } from './stock.repository.js';

/** Composition root: both repositories over the request-scoped DB, gated by the RFQ service. */
const service = (req: Request) =>
  createStockDemandService({
    demandRepo: createStockDemandRepository(req.db),
    stockRepo: createStockRepository(req.db),
    rfq: createRfqService({ repo: createRfqRepository(req.db) }),
  });

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** A file-name-safe version of a project name: letters, digits and single hyphens. */
const fileSlug = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'project';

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

  /** One project's "to buy" list as an .xlsx download. */
  exportToBuy: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const toBuy = await service(req).getToBuy({
      vendorOrgId: req.membership.orgId,
      projectId,
    });
    const generatedAt = new Date();
    const file = await buildToBuyWorkbook({ ...toBuy, generatedAt });
    const filename = `${fileSlug(toBuy.projectName)}-to-buy-${generatedAt.toISOString().slice(0, 10)}.xlsx`;

    req.log.info(
      { vendorOrgId: req.membership.orgId, projectId, lineCount: toBuy.lines.length },
      'to-buy list exported',
    );
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', file.length);
    res.end(file);
  },

  /** One project's requirement, line by line, against the vendor's stock. */
  getProjectDemand: async (req: Request, res: Response): Promise<void> => {
    if (!req.membership) throw createError(403, 'No vendor membership');

    const { projectId } = req.params;
    if (!isUuid(projectId)) throw createError(400, 'Invalid project id');

    const demand = await service(req).getProjectDemand({
      vendorOrgId: req.membership.orgId,
      projectId,
    });

    const { summary } = demand;
    req.log.info(
      {
        vendorOrgId: req.membership.orgId,
        projectId,
        projectType: demand.projectType,
        lineCount: summary.lineCount,
        notStockedCount: summary.notStockedCount,
        coveragePercent: summary.coveragePercent,
      },
      'stock demand read',
    );
    res.json(demand);
  },
};
