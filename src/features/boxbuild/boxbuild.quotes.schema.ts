import { BOX_BUILD_LINE_KINDS, CURRENCIES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Box build quote schemas — the vendor's side of the quote sheet.
 *
 * Money is a 2dp decimal STRING everywhere, never a JSON number. The columns are
 * numeric(14,2) and the cost lines carry money inside jsonb; a float does not survive
 * multiplying and summing sub-lines exactly, and the sheet's printed lines must add up to its
 * printed total. Totals are never accepted from a client — the server derives them.
 */

/** A rupee amount to two places, as a string. */
const moneySchema = z.string().openapi({ example: '35757.00' });

/**
 * Create the caller's offer HEADER. Categories are saved one at a time afterwards, so the body
 * carries no lines and no amounts. `totalUnits` / `boardsCount` are not accepted either: they
 * are the basis the offer is priced against, copied from the project rather than asserted by
 * the vendor.
 */
export const createBoxBuildQuoteOfferSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    // One rate for the whole sheet, in basis points (1800 = 18%). The bounds only keep it a real
    // percentage (0–100%); they cannot tell 18 bps from a mistyped 18%, so a client must always
    // send basis points.
    taxRateBps: z.number().int().min(0).max(10000).default(0),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .openapi('CreateBoxBuildQuoteOffer');

export type CreateBoxBuildQuoteOfferInput = z.infer<
  typeof createBoxBuildQuoteOfferSchema
>;

/** One sub-line of a category's cost. Keys match assembly's cost lines. */
export const boxbuildQuoteCostLineSchema = z
  .object({
    unitType: z.string(),
    label: z.string(),
    quantity: z.number().int(),
    unitCost: moneySchema,
    amortization: z.boolean(),
    note: z.string().optional(),
  })
  .openapi('BoxBuildQuoteCostLine');

/** One saved category of an offer: cost + margin, with the working behind the cost. */
export const boxbuildQuoteLineSchema = z
  .object({
    id: z.string().uuid(),
    lineKind: z.enum(BOX_BUILD_LINE_KINDS),
    costAmount: moneySchema,
    marginBps: z.number().int(),
    marginAmount: moneySchema,
    totalAmount: moneySchema,
    taxCode: z.string().nullable(),
    costBreakdown: z.array(boxbuildQuoteCostLineSchema).nullable(),
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildQuoteLine');

export type BoxBuildQuoteLine = z.infer<typeof boxbuildQuoteLineSchema>;

/**
 * An offer: the header, the author resolved to `{ id, name }`, the categories saved so far in
 * sheet order, and the ones still missing. Categories are saved one at a time, so an offer is
 * forwardable only once `missingLineKinds` is empty.
 */
export const boxbuildQuoteOfferSchema = z
  .object({
    id: z.string().uuid(),
    boxbuildQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    quotedByMembership: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    currency: z.string(),
    // The basis the offer was priced against, snapshotted from the project.
    totalUnits: z.number().int(),
    boardsCount: z.number().int(),
    subtotalAmount: moneySchema,
    // One rate for the whole sheet, in basis points (1800 = 18%).
    taxRateBps: z.number().int(),
    taxAmount: moneySchema,
    totalAmount: moneySchema,
    note: z.string().nullable(),
    lines: z.array(boxbuildQuoteLineSchema),
    missingLineKinds: z.array(z.enum(BOX_BUILD_LINE_KINDS)),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildQuoteOffer');

export type BoxBuildQuoteOffer = z.infer<typeof boxbuildQuoteOfferSchema>;

/** A vendor org's own offers on a project (its team's + the owner's), plus which one it has
 *  forwarded to the customer (`forwardedOfferId`, null if none). */
export const boxbuildQuoteListSchema = z
  .object({
    offers: z.array(boxbuildQuoteOfferSchema),
    forwardedOfferId: z.string().uuid().nullable(),
  })
  .openapi('BoxBuildQuoteList');

export type BoxBuildQuoteList = z.infer<typeof boxbuildQuoteListSchema>;
