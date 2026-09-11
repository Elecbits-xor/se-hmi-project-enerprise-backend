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

/** A money amount a client sends: non-negative, at most 12 whole digits and 2 decimals — what a
 *  numeric(14,2) column can hold. "107", "107.5" and "107.50" are all accepted. */
const moneyInputSchema = z
  .string()
  .regex(
    /^\d{1,12}(\.\d{1,2})?$/,
    'must be a non-negative amount with at most 2 decimal places',
  )
  .openapi({ example: '107.50' });

/** One tax rate for the whole sheet, in basis points (1800 = 18%). The bounds only keep it a real
 *  percentage (0–100%); they cannot tell 18 bps from a mistyped 18%, so a client must always
 *  send basis points. */
const taxRateBpsSchema = z.number().int().min(0).max(10000);

/**
 * Create the caller's offer HEADER. Categories are saved one at a time afterwards, so the body
 * carries no lines and no amounts. `totalUnits` / `boardsCount` are not accepted either: they
 * are the basis the offer is priced against, copied from the project rather than asserted by
 * the vendor.
 */
export const createBoxBuildQuoteOfferSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    taxRateBps: taxRateBpsSchema.default(0),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .openapi('CreateBoxBuildQuoteOffer');

export type CreateBoxBuildQuoteOfferInput = z.infer<
  typeof createBoxBuildQuoteOfferSchema
>;

/**
 * Edit the offer HEADER. Every field is optional, but at least one must be present, so an empty
 * body is a 400 rather than a write that changes nothing. An absent field is left as it is;
 * `note: null` clears the note. No amounts: a changed tax rate re-derives the tax and total from
 * the categories already saved.
 */
export const updateBoxBuildQuoteOfferSchema = z
  .object({
    currency: z.enum(CURRENCIES).optional(),
    taxRateBps: taxRateBpsSchema.optional(),
    note: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'At least one field must be provided',
  })
  .openapi('UpdateBoxBuildQuoteOffer');

export type UpdateBoxBuildQuoteOfferInput = z.infer<
  typeof updateBoxBuildQuoteOfferSchema
>;

/** One sub-line of a category's cost, as a client sends it. Keys match assembly's cost lines. */
export const boxbuildQuoteCostLineInputSchema = z
  .object({
    unitType: z.string().trim().min(1).max(64), // e.g. "assembly_smt", "tooling"
    label: z.string().trim().min(1).max(200),
    quantity: z.number().int().positive().max(1_000_000_000),
    unitCost: moneyInputSchema,
    // A one-time cost (tooling, setup, a fixture) rather than a per-unit one. Informational: it
    // does not change the sum.
    amortization: z.boolean().default(false),
    note: z.string().trim().max(500).optional(),
  })
  .strict()
  .openapi('BoxBuildQuoteCostLineInput');

export type BoxBuildQuoteCostLineInput = z.infer<typeof boxbuildQuoteCostLineInputSchema>;

/**
 * Save ONE category of an offer — the whole category, replacing what was there. The line kind
 * comes from the path. No amount is accepted: the cost is derived from `costBreakdown`, the
 * margin from `marginBps`, and the offer's totals from every saved line.
 */
export const saveBoxBuildQuoteLineSchema = z
  .object({
    // Null or omitted: the category is priced at nothing, with no working to show.
    costBreakdown: z
      .array(boxbuildQuoteCostLineInputSchema)
      .min(1)
      .max(100)
      .nullable()
      .default(null),
    // Markup on cost in basis points (1000 = 10%). Above 10000 is ordinary for a markup; the
    // ceiling only keeps the value inside an integer column.
    marginBps: z.number().int().min(0).max(1_000_000).default(0),
    // HSN (goods) or SAC (services) — what the category supplies.
    taxCode: z.string().trim().min(1).max(16).nullable().default(null),
    note: z.string().trim().max(2000).nullable().default(null),
  })
  .strict()
  .openapi('SaveBoxBuildQuoteLine');

export type SaveBoxBuildQuoteLineInput = z.infer<typeof saveBoxBuildQuoteLineSchema>;

/** One sub-line of a category's cost, as returned. Keys match assembly's cost lines. */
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

/**
 * Forward one of the org's offers to the customer, or withdraw it. A uuid forwards that offer —
 * or switches the org's forward to it — and needs all eight categories saved; `null` withdraws
 * whatever is forwarded. Required either way, so a withdraw is always said out loud rather than
 * inferred from a missing field.
 */
export const setBoxBuildForwardedOfferSchema = z
  .object({ offerId: z.string().uuid().nullable() })
  .strict()
  .openapi('SetBoxBuildForwardedOffer');

export type SetBoxBuildForwardedOfferInput = z.infer<
  typeof setBoxBuildForwardedOfferSchema
>;

/**
 * A forwarded offer as the CUSTOMER compares it: the quoting org, the priced sheet and every
 * category, plus `selectionId` — the vendor org's forward, which is what the customer accepts.
 * The vendor's internal author and quote-sheet id are left out, and so is `missingLineKinds`:
 * only a complete offer can be forwarded.
 *
 * Every category is shown as the vendor priced it, margin and pre-margin working included, as
 * assembly shows its offers. That discloses the vendor's markup, so expect this shape to narrow.
 */
export const boxbuildCustomerQuoteSchema = boxbuildQuoteOfferSchema
  .omit({ boxbuildQuoteId: true, quotedByMembership: true, missingLineKinds: true })
  .extend({ selectionId: z.string().uuid() })
  .openapi('BoxBuildCustomerQuote');

export type BoxBuildCustomerQuote = z.infer<typeof boxbuildCustomerQuoteSchema>;

/** The customer's compare list: every vendor org's forwarded offer, cheapest total first, and
 *  which forward the customer has accepted (`acceptedSelectionId`, null if none). */
export const boxbuildCustomerQuoteListSchema = z
  .object({
    quotes: z.array(boxbuildCustomerQuoteSchema),
    acceptedSelectionId: z.string().uuid().nullable(),
  })
  .openapi('BoxBuildCustomerQuoteList');

export type BoxBuildCustomerQuoteList = z.infer<typeof boxbuildCustomerQuoteListSchema>;

/** Accept one vendor org's forwarded quote — its `selectionId` from the compare list — or clear
 *  the choice with `null`. Required either way, as the vendor's forward body is. */
export const setBoxBuildAcceptedQuoteSchema = z
  .object({ selectionId: z.string().uuid().nullable() })
  .strict()
  .openapi('SetBoxBuildAcceptedQuote');

export type SetBoxBuildAcceptedQuoteInput = z.infer<
  typeof setBoxBuildAcceptedQuoteSchema
>;
