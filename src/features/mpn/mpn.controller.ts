import type { Request, Response } from 'express';
import createError from 'http-errors';
import { logger } from '../../config/logger.js';
import { getComponentsDb } from '../../db/componentsClient.js';
import { createMpnRepository, type MpnRepository } from './mpn.repository.js';
import type { MpnLookupInput } from './mpn.schema.js';
import { createTavilyClient } from '../../shared/tavily.js';
import { createMpnDiscoveryService } from './mpn.discovery.service.js';
import { createMpnService } from './mpn.service.js';
import { createTavilyVerifier } from './mpn.tavily.js';

/**
 * The catalog repository, or undefined when the components DB is disabled /
 * misconfigured — the lookup then relies on the Tavily web fallback alone
 * instead of failing outright.
 */
const catalogRepo = (): MpnRepository | undefined => {
  try {
    return createMpnRepository(getComponentsDb());
  } catch (err) {
    logger.warn(
      { err },
      'components catalog unavailable; MPN lookup relies on web fallback',
    );
    return undefined;
  }
};

/**
 * Composition root: wire the catalog tier, the web existence check, and
 * discovery (all three share one Tavily client). Every source is optional, so we
 * 503 only when NEITHER the catalog nor web search is available — otherwise the
 * enabled tier answers and the other is simply skipped. With no Tavily key,
 * description-only items come back with an empty candidate list.
 */
const service = () => {
  const repo = catalogRepo();
  const client = createTavilyClient();
  const web = createTavilyVerifier({ client });
  if (!repo && !client.isConfigured()) {
    throw createError(503, 'MPN lookup is not configured', {
      code: 'MPN_LOOKUP_UNAVAILABLE',
    });
  }
  return createMpnService({
    repo,
    web,
    discovery: createMpnDiscoveryService({ client }),
  });
};

/** HTTP layer for MPN lookups. `authenticate` ran, so the caller has a valid token. */
export const mpnController = {
  lookup: async (req: Request, res: Response): Promise<void> => {
    const { items }: MpnLookupInput = req.body;
    res.json(await service().lookup(items));
  },
};
