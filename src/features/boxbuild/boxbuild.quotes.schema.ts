import {
  BOX_BUILD_LINE_KINDS,
  CURRENCIES,
  type BoxBuildLineKind,
} from '../../shared/constants/constants.js';
import { moneyInputSchema, moneySchema } from '../../shared/helpers/money.js';
import { taxCodeField } from '../../shared/helpers/tax-code.js';
import { z } from '../../shared/zod.js';

/**
 * Box build quote schemas — the vendor's side of the quote sheet.
 *
 * Money is a 2dp decimal STRING everywhere, never a JSON number. The columns are
 * numeric(14,2) and the cost lines carry money inside jsonb; a float does not survive
 * multiplying and summing sub-lines exactly, and the sheet's printed lines must add up to its
 * printed total. Totals are never accepted from a client — the server derives them.
 */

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
    // IDs in, snapshots out. The client picks from the global lists and sends only the id; the
    // service resolves each one and freezes code/name/symbol onto the stored sub-line. Accepting
    // the snapshot itself would let a caller print a unit the catalogue never had.
    uomId: z.string().uuid(),
    packagingId: z.string().uuid().nullable().default(null),
    label: z.string().trim().min(1).max(200),
    quantity: z.number().int().positive().max(1_000_000_000),
    // What the vendor pays per unit — the only money accepted from the client. `landedUnitCost`
    // and `quotedUnitPrice` are derived on save and would be ignored if sent.
    sourcedUnitCost: moneyInputSchema,
    // Markup on the landed cost in bps (1700 = 17%), PER SUB-LINE. A category mixes parts with
    // different markups, so a single category rate could not express what a vendor actually
    // quotes. Floor only: 100% markup (10000) is ordinary, but a negative markup is a discount,
    // which this schema deliberately does not model. This replaces the dropped
    // `boxbuild_quote_lines.margin_bps` CHECK, so the floor now lives here.
    marginBps: z.number().int().min(0).max(1_000_000).default(0),
    // HSN (goods) or SAC (services) for THIS sub-line — one category can mix a connector and an
    // MCU under different codes, which a single category-level code could not say.
    taxCode: taxCodeField.nullable().default(null),
    // A one-time cost (tooling, setup, a fixture) rather than a per-unit one. Informational: it
    // does not change the sum.
    amortization: z.boolean().default(false),
    // `description`, not `note`: the CATEGORY has a `note` of its own, and two fields a word
    // apart at different levels is how someone writes to the wrong one.
    description: z.string().trim().max(500).optional(),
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
    // No `marginBps` and no `taxCode` here any more — both moved INTO each sub-line, because a
    // category mixes parts with different markups and different HSN/SAC codes. The category's
    // margin is now an outcome (Σ of the sub-lines), not an input.
    note: z.string().trim().max(2000).nullable().default(null),
  })
  .strict()
  .openapi('SaveBoxBuildQuoteLine');

export type SaveBoxBuildQuoteLineInput = z.infer<typeof saveBoxBuildQuoteLineSchema>;

/** A UOM as frozen onto a sub-line. Shared by the vendor and customer shapes — a unit is not
 *  commercially sensitive, so both sides see the same one. */
export const quoteUomSnapshotSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    category: z.string(),
  })
  .openapi('QuoteUomSnapshot');

export const quotePackagingSnapshotSchema = z
  .object({ id: z.string().uuid(), code: z.string(), name: z.string() })
  .openapi('QuotePackagingSnapshot');

/** One sub-line as the VENDOR gets it back: the whole chain, sourced through quoted, so the
 *  seller can see the buyer's number without recomputing it. */
export const boxbuildQuoteCostLineSchema = z
  .object({
    uom: quoteUomSnapshotSchema,
    packaging: quotePackagingSnapshotSchema.nullable(),
    label: z.string(),
    quantity: z.number().int(),
    sourcedUnitCost: moneySchema,
    landedUnitCost: moneySchema,
    marginBps: z.number().int(),
    quotedUnitPrice: moneySchema,
    taxCode: z.string().nullable().optional(),
    amortization: z.boolean(),
    description: z.string().optional(),
  })
  .openapi('BoxBuildQuoteCostLine');

/**
 * One saved category as the VENDOR sees it: the three amounts plus the working behind them.
 *
 * No `marginBps` and no `taxCode` at this level — both are per sub-line now. A category no
 * longer has a single margin RATE, only an amount; a sheet wanting to print "17%" has to derive
 * it (`totalMargin / totalLandedCost`) rather than read it.
 */
export const boxbuildQuoteLineSchema = z
  .object({
    id: z.string().uuid(),
    lineKind: z.enum(BOX_BUILD_LINE_KINDS),
    // Named for which side of the markup each sits on. Only `totalQuotedAmount` ever reaches
    // the customer — see `boxbuildCustomerQuoteLineSchema`.
    totalSourcedCost: moneySchema,
    totalLandedCost: moneySchema,
    totalMargin: moneySchema,
    totalQuotedAmount: moneySchema,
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
 * One sub-line as the BUYER sees it: what it is, how many, what each costs them, what the row
 * comes to. `quantity × quotedUnitPrice === quotedAmount` exactly, because the markup was
 * applied to the unit on save — that multiply-out is the check a buyer actually performs.
 *
 * Absent by design: `sourcedUnitCost`, `landedUnitCost`, `marginBps`. Those are the seller's buy
 * price and its markup, and disclosing them to the buyer is the bug this shape exists to close
 * (note 62 §4).
 */
export const boxbuildCustomerCostLineSchema = z
  .object({
    uom: quoteUomSnapshotSchema,
    packaging: quotePackagingSnapshotSchema.nullable(),
    label: z.string(),
    quantity: z.number().int(),
    quotedUnitPrice: moneySchema,
    quotedAmount: moneySchema,
    // Kept: it declares WHAT IS SUPPLIED, which the buyer needs for its own tax treatment. It
    // says nothing about price.
    taxCode: z.string().nullable().optional(),
    amortization: z.boolean(),
    description: z.string().optional(),
  })
  .openapi('BoxBuildCustomerCostLine');

export type BoxBuildCustomerCostLine = z.infer<typeof boxbuildCustomerCostLineSchema>;

/** One priced category as the buyer sees it: the price and the working, never the cost. */
export const boxbuildCustomerQuoteLineSchema = z
  .object({
    id: z.string().uuid(),
    lineKind: z.enum(BOX_BUILD_LINE_KINDS),
    quotedAmount: moneySchema,
    breakdown: z.array(boxbuildCustomerCostLineSchema).nullable(),
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildCustomerQuoteLine');

export type BoxBuildCustomerQuoteLine = z.infer<typeof boxbuildCustomerQuoteLineSchema>;

/** A price per quote category — all eight keys, "0.00" where the SKU costs nothing there. */
const categoryPricesSchema = z.object(
  Object.fromEntries(BOX_BUILD_LINE_KINDS.map((kind) => [kind, moneySchema])) as Record<
    BoxBuildLineKind,
    typeof moneySchema
  >,
);

/**
 * One SKU of an offer priced from a costing sheet, as the customer is shown it: the volume, the
 * unit price and its split into the eight quote categories, the contract value
 * (`unitPrice × volume`), and the SKU's one-time NRE charges. Money is a 2dp string in the
 * offer's currency, from the same rounding that wrote the offer's lines, so the category prices
 * add up to `unitPrice` and the SKUs' contract values to the offer subtotal exactly.
 */
export const boxbuildClientTermsSheetSchema = z
  .object({
    sheetId: z.string().uuid(),
    revision: z.number().int(),
    skuCode: z.string(),
    title: z.string(),
    volume: z.number().int(),
    unitPrice: moneySchema,
    categoryPrices: categoryPricesSchema,
    contractValue: moneySchema,
    nre: z.array(z.object({ item: z.string(), amount: moneySchema, status: z.string() })),
    nreTotal: moneySchema,
  })
  .openapi('BoxBuildClientTermsSheet');

export type BoxBuildClientTermsSheet = z.infer<typeof boxbuildClientTermsSheetSchema>;

/**
 * The terms a vendor sent with an offer it priced from costing sheets — per SKU prices and NRE,
 * validity, payment / delivery / lead time, assumptions and the items still to be quoted.
 *
 * An ALLOWLIST, like the customer quote below: built field by field from the stored terms, so
 * nothing the vendor keeps beside them (its costs, overheads, margins, its own send record) can
 * reach the buyer by being added to the stored shape.
 */
export const boxbuildClientTermsSchema = z
  .object({
    source: z.literal('costing'),
    currency: z.string(),
    sheets: z.array(boxbuildClientTermsSheetSchema),
    validUntil: z.string().openapi({ example: '2026-12-31' }),
    paymentTerms: z.string(),
    deliveryTerms: z.string(),
    leadTime: z.string(),
    assumptions: z.array(z.string()),
    openItems: z.array(
      z.object({ item: z.string(), type: z.string(), action: z.string() }),
    ),
    note: z.string().nullable(),
  })
  .openapi('BoxBuildClientTerms');

export type BoxBuildClientTermsDto = z.infer<typeof boxbuildClientTermsSchema>;

/**
 * A forwarded offer as the customer sees it.
 *
 * Written out field by field rather than `.omit()`-ed off the vendor shape ON PURPOSE. An omit
 * list is a denylist: every field added to the vendor schema later would appear here too,
 * silently, and the only thing between a new internal field and the buyer is whoever remembers
 * to extend the omit. An allowlist fails the other way — a new field stays invisible until
 * someone publishes it deliberately.
 *
 * The header's `subtotalAmount` / `taxAmount` / `totalAmount` stay: those ARE the price.
 */
export const boxbuildCustomerQuoteSchema = z
  .object({
    id: z.string().uuid(),
    selectionId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    currency: z.string(),
    totalUnits: z.number().int(),
    boardsCount: z.number().int(),
    subtotalAmount: moneySchema,
    taxRateBps: z.number().int(),
    taxAmount: moneySchema,
    totalAmount: moneySchema,
    note: z.string().nullable(),
    lines: z.array(boxbuildCustomerQuoteLineSchema),
    // Present when the vendor priced this offer from its costing sheets; null when it was
    // priced by hand.
    clientTerms: boxbuildClientTermsSchema.nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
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
