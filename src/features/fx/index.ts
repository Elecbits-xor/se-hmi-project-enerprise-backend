/**
 * Public surface of the FX module — stored exchange rates, one per pair per business day.
 *
 * The rate is READ from the table by everything that converts (a screen through `/fx/rates`, the
 * charge through the service) and WRITTEN only by the nightly schedule in `src/cron/fxRate.cron.ts`. Nothing else calls a rate
 * provider, so a page render never depends on a third party being up.
 *
 * Other code imports from here, not from the individual files.
 */
export { fxRoutes } from './fx.routes.js';
export { registerFxDocs } from './fx.docs.js';
export { istDate } from './fx.provider.js';
export { createFxRepository } from './fx.repository.js';
export {
  createFxService,
  FX_FROM_CURRENCY,
  FX_TO_CURRENCY,
  FX_RATE_STALE_AFTER_DAYS,
} from './fx.service.js';
export type { FxRate, FxService } from './fx.service.js';
export type { FxRateDto, FxRateList } from './fx.schema.js';
