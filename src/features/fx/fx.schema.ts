import { z } from '../../shared/zod.js';

/**
 * One stored exchange rate, as published to a client.
 *
 * `asOf` is not decoration: reference rates are published on working days, so a Monday response
 * legitimately carries Friday's rate, and a screen that shows a converted price has to be able to
 * say which day it is quoting. `isStale` is the same fact pre-answered, so a client does not have
 * to reimplement the calendar.
 *
 * `rate` is a number rather than a decimal string because this value is DISPLAYED, never billed —
 * the charge converts server-side on the rate frozen onto the order.
 */
export const fxRateSchema = z
  .object({
    fromCurrency: z.string().length(3),
    toCurrency: z.string().length(3),
    rate: z.number().positive(),
    asOf: z.string(), // 'YYYY-MM-DD' — a date column, so no time to render
    source: z.string(),
    isStale: z.boolean(),
  })
  .openapi('FxRate');

export const fxRateListSchema = z
  .object({ rates: z.array(fxRateSchema) })
  .openapi('FxRateList');

export type FxRateDto = z.infer<typeof fxRateSchema>;
export type FxRateList = z.infer<typeof fxRateListSchema>;
