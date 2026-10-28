import { CURRENCIES, FAB_QUOTE_SOURCES } from '../../shared/constants/constants.js';
import { moneyInputSchema, moneySchema } from '../../shared/helpers/money.js';
import { taxCodeField } from '../../shared/helpers/tax-code.js';
import { z } from '../../shared/zod.js';

/**
 * Fabrication-quote schemas. A quoting-side member submits an OFFER for a fabrication project.
 *
 * `costBreakdown` is an ARRAY of priced lines, the same shape assembly and box build use — it
 * was a single keyed object of eight fixed names, which could not hold a vendor pricing more
 * than one thing. A fab line carries the MCMA uplift block those two do not, because a fab line
 * is one board: it has an HSN code, a country of origin and a single source currency, so every
 * MCMA input has a well-defined value (note 62 §2).
 *
 * ONE CURRENCY throughout — the offer's own. Whatever a provider priced in, the uplifts are
 * applied in that same currency; converting is a separate decision taken at order time.
 *
 * Totals are NOT accepted from the client — the backend derives every one of them.
 */

/**
 * The UOM and packaging a line is priced in, as returned: snapshots frozen at save time, not
 * live lookups. Renaming a unit in the catalogue must not change what an issued quote says.
 */
const uomSnapshotSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    category: z.string(),
  })
  .openapi('FabQuoteUomSnapshot');

const packagingSnapshotSchema = z
  .object({ id: z.string().uuid(), code: z.string(), name: z.string() })
  .openapi('FabQuotePackagingSnapshot');

/**
 * One cost line as the frontend SENDS it.
 *
 * Ids in, snapshots out. `sourcedUnitCost` and the uplifts are the only money accepted;
 * `landedUnitCost` and `quotedUnitPrice` are derived on save and ignored if sent.
 */
export const fabCostLineInputSchema = z
  .object({
    uomId: z.string().uuid(),
    packagingId: z.string().uuid().nullable().default(null),
    label: z.string().trim().min(1).max(200),
    quantity: z.number().int().positive().max(1_000_000_000),
    sourcedUnitCost: moneyInputSchema,

    /*
     * The MCMA uplift block, per unit and in the offer's own currency. Fabrication takes the
     * FULL model (note 62 §2): an offshore bare board is dutiable goods, so a quote without the
     * duty block is simply wrong.
     */
    freight: moneyInputSchema.default('0'),
    insurance: moneyInputSchema.default('0'),
    /*
     * Anti-dumping duty, as a RATE on the assessable value. A rate, not an amount: an amount
     * drifts from the rate that produced it the moment anything upstream changes.
     *
     * The ONLY duty fabrication collects. Basic customs duty and the social welfare surcharge
     * were removed — see `FabCostLine.antiDumpingDuty` for why a service with no HSN classifier
     * carries fewer rates than one that has one.
     *
     * Defaults to 0 HERE, not to 30. The 30% belongs to a JLCPCB-sourced line and is applied
     * where that line is built; a vendor pricing by hand states their own rate, and a form that
     * silently pre-charged them 30% would be quoting a duty they never entered.
     */
    antiDumpingDuty: z.number().min(0).max(100).default(0),
    /* Inland freight and handling this side of the border. */
    inland: moneyInputSchema.default('0'),

    /* Markup on the LANDED cost in bps (1500 = 15%), per line. Floor only: 100% markup is
     * ordinary, a negative markup is a discount this schema does not model. */
    marginBps: z.number().int().min(0).max(1_000_000).default(0),
    taxCode: taxCodeField.nullable().default(null),
    amortization: z.boolean().default(false),
    description: z.string().trim().max(500).optional(),
  })
  .strict()
  .openapi('FabCostLineInput');

export type FabCostLineInput = z.infer<typeof fabCostLineInputSchema>;

/**
 * What a provider refresh run produced.
 *
 * Counts as well as the offers, so the caller can say "2 priced, 1 refused" without reloading
 * and comparing. A run that prices nothing is a 200 with `priced: 0` — the providers answered,
 * they just would not quote this board, which is an ordinary outcome and not an error.
 */
export const refreshFabQuotesResultSchema = z
  .object({
    priced: z.number().int(),
    failed: z.number().int(),
    /* False when the customer has already accepted the current pick: the prices were fetched
     * and stored, but the forwarded offer was deliberately left alone. */
    forwarded: z.boolean(),
    offers: z.array(z.lazy(() => fabQuoteOfferSchema)),
  })
  .openapi('RefreshFabQuotesResult');

export type RefreshFabQuotesResult = z.infer<typeof refreshFabQuotesResultSchema>;

/** One cost line as the VENDOR gets it back: the whole chain, sourced through quoted. */
export const fabCostLineSchema = z
  .object({
    uom: uomSnapshotSchema,
    packaging: packagingSnapshotSchema.nullable(),
    label: z.string(),
    quantity: z.number().int(),
    sourcedUnitCost: moneySchema,
    freight: moneySchema,
    insurance: moneySchema,
    antiDumpingDuty: z.number(),
    inland: moneySchema,
    landedUnitCost: moneySchema,
    marginBps: z.number().int(),
    quotedUnitPrice: moneySchema,
    taxCode: z.string().nullable().optional(),
    amortization: z.boolean(),
    description: z.string().optional(),
  })
  .openapi('FabCostLine');

/** Add / modify a fab offer. `currency` + `costBreakdown` describe the quote; the totals are
 *  priced server-side. `projectId`/org come from the path, the author from the caller. */
export const addFabQuoteSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    costBreakdown: z.array(fabCostLineInputSchema).min(1).max(100),
    /*
     * One tax rate for the whole offer, in basis points (1800 = 18%), exactly as assembly and
     * box build carry it. A fabrication job is invoiced as a single supply, not one invoice per
     * line. Defaults to 0: the server assumes no rate on the vendor's behalf.
     */
    taxRateBps: z.number().int().min(0).max(10000).default(0),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .openapi('AddFabQuote');

export type AddFabQuoteInput = z.infer<typeof addFabQuoteSchema>;

/** A fab offer as returned. Money is in rupees (major units) as quoted; the fab checkout
 *  contributor converts to paise. `costBreakdown` is echoed exactly as submitted. */
export const fabQuoteOfferSchema = z
  .object({
    id: z.string().uuid(),
    fabQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    // 'vendor' for an org's own submitted price; a provider name (jlcpcb/…) for a fetched one;
    // 'offline_vendor' for elecbits' mirror of a price one of its own vendors quoted.
    source: z.enum(FAB_QUOTE_SOURCES),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org (elecbits for API sources)
    quotedByMembershipId: z.string().uuid().nullable(), // the person (null for API / removed)
    currency: z.string(),
    costBreakdown: z.array(fabCostLineSchema), // the priced lines, full chain
    /*
     * What an external provider could not take as the customer configured it. Null or empty
     * means this price is for exactly the board specified; anything in it means a near
     * neighbour, and whoever forwards the quote decides whether that is the same board.
     *
     * VENDOR-SIDE ONLY — deliberately absent from `customerFabForwardedQuoteSchema`. The
     * customer sees one price from Elecbits, not that it came from a board house that would not
     * do the 3oz copper.
     */
    providerAdjustments: z
      .array(
        z.object({
          param: z.string(),
          label: z.string(),
          requested: z.string(),
          applied: z.string().nullable(),
          kind: z.enum(['omitted', 'substituted', 'defaulted']),
        }),
      )
      .nullable(),
    subtotalAmount: z.number(), // Σ quantity × quotedUnitPrice
    taxRateBps: z.number().int(), // one rate on the whole offer
    taxAmount: z.number(), // subtotal × rate, rounded once
    totalAmount: z.number(), // subtotal + tax; converted to paise at checkout
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('FabQuoteOffer');

export type FabQuoteOffer = z.infer<typeof fabQuoteOfferSchema>;

/** An offer as the LIST returns it: the quoting org and the author's membership each resolved to
 *  `{ id, name }` (member name null if unset; the whole membership null if the member is gone)
 *  so the owner sees who quoted. */
export const fabQuoteOfferWithMemberSchema = fabQuoteOfferSchema
  .omit({ quotedByOrgId: true, quotedByMembershipId: true })
  .extend({
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    quotedByMembership: z
      .object({ id: z.string().uuid(), name: z.string().nullable() })
      .nullable(),
    /* The supplier a MIRROR was copied from, resolved through `source_quote_offer_id`. Null on
     * anything this org priced itself. It is the only way to name that supplier: `source`
     * records how the price was obtained, so every offline one reads `offline_vendor`. */
    sourcedFromOrg: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  })
  .openapi('FabQuoteOfferWithMember');

export type FabQuoteOfferWithMember = z.infer<typeof fabQuoteOfferWithMemberSchema>;

/** A quoting org's own offers on a project (its team's + the owner's), plus which offer it has
 *  currently forwarded to the client (`forwardedOfferId`, null if none) — the list an
 *  admin/owner reads to pick one to forward. */
export const fabQuoteListSchema = z
  .object({
    offers: z.array(fabQuoteOfferWithMemberSchema),
    forwardedOfferId: z.string().uuid().nullable(),
    /*
     * The CUSTOMER accepted the forwarded offer. The same field, and the same meaning, as
     * component sourcing's vendor grid carries per line — it was missing on these two trees, so
     * the screens inferred it from the RFQ recipient's status on another endpoint, which held
     * only because an org forwards exactly one offer.
     *
     * Reversible: it goes back to false if the customer clears the acceptance or picks another
     * vendor, so it is read live rather than stamped.
     */
    isAccepted: z.boolean(),
  })
  .openapi('FabQuoteList');

export type FabQuoteList = z.infer<typeof fabQuoteListSchema>;

/**
 * One cost line as the BUYER sees it.
 *
 * `quantity × quotedUnitPrice === quotedAmount` exactly, because the markup was applied to the
 * unit on save — that multiply-out is the check a buyer actually performs.
 *
 * Absent by design: `sourcedUnitCost`, `landedUnitCost`, `marginBps`, and the whole uplift block
 * (`freight`, `insurance`, `antiDumpingDuty`, `inland`). Those
 * are the seller's cost and how it was built up; the buyer is owed the price, not the working.
 */
export const customerFabCostLineSchema = z
  .object({
    uom: uomSnapshotSchema,
    packaging: packagingSnapshotSchema.nullable(),
    label: z.string(),
    quantity: z.number().int(),
    quotedUnitPrice: moneySchema,
    quotedAmount: moneySchema,
    // Kept: it declares WHAT IS SUPPLIED, which the buyer needs for its own tax treatment, and
    // says nothing about price.
    taxCode: z.string().nullable().optional(),
    amortization: z.boolean(),
    description: z.string().optional(),
  })
  .openapi('CustomerFabCostLine');

export type CustomerFabCostLine = z.infer<typeof customerFabCostLineSchema>;

/**
 * A forwarded quote as the CUSTOMER sees it: the quoting ORG and the offer's price, keyed by
 * the tier-2 `selectionId` (the accept target).
 *
 * Written out field by field rather than `.omit()`-ed off the vendor shape ON PURPOSE. The omit
 * form stripped only the internal IDS, so the whole `costBreakdown` crossed with the seller's
 * cost, its markup and its duty rates in it. An omit list is a denylist: every field added to
 * the vendor schema later appears here too, silently. An allowlist fails the other way — a new
 * field stays invisible until someone publishes it deliberately.
 *
 * `subtotalAmount` / `taxRateBps` / `taxAmount` / `totalAmount` stay: those ARE the price.
 */
export const customerFabForwardedQuoteSchema = z
  .object({
    id: z.string().uuid(),
    selectionId: z.string().uuid(),
    projectId: z.string().uuid(),
    /*
     * NO `source` HERE, and the omission is the point.
     *
     * It used to be published on the reasoning that a customer is entitled to know a bare board
     * came from an external fab. Nothing ever rendered it: the only consumer was
     * `quoteSourceLabel` in the frontend, which was never called from a screen — and which
     * mapped 'jlcpcb' to "Priced automatically" anyway, refusing to name the supplier.
     *
     * Meanwhile the field is the one thing on this response that CAN name Elecbits' upstream.
     * `mirrorForwardedOffer` forces it to 'offline_vendor' on a mirrored row for exactly that
     * reason, which made one line in a write path the only thing standing between a stored
     * provider name and a customer reading it — in the JSON, whatever the screen draws.
     *
     * So it is off the wire. Who quoted is `quotedByOrg`, which is the question the field was
     * said to answer. The three other services already publish no `source` to a customer;
     * sourcing goes further and does not even select it in the repository.
     */
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    currency: z.string(),
    costBreakdown: z.array(customerFabCostLineSchema),
    subtotalAmount: z.number(),
    taxRateBps: z.number().int(),
    taxAmount: z.number(),
    totalAmount: z.number(),
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('CustomerFabForwardedQuote');

export type CustomerFabForwardedQuote = z.infer<typeof customerFabForwardedQuoteSchema>;

/** The customer's view of a project's quotes: every quoting org's forwarded offer (one per org),
 *  plus which selection (if any) the customer has already accepted. */
export const customerFabQuoteListSchema = z
  .object({
    acceptedSelectionId: z.string().uuid().nullable(),
    quotes: z.array(customerFabForwardedQuoteSchema),
  })
  .openapi('CustomerFabQuoteList');

export type CustomerFabQuoteList = z.infer<typeof customerFabQuoteListSchema>;

/** The customer's quote decision — accept one forwarded quote, or clear it. `selectionId` is a
 *  tier-2 org selection id (from the compare list); non-null accepts it, `null` un-selects. */
export const setFabAcceptedQuoteSchema = z
  .object({ selectionId: z.string().uuid().nullable() })
  .strict()
  .openapi('SetFabAcceptedQuote');

export type SetFabAcceptedQuoteInput = z.infer<typeof setFabAcceptedQuoteSchema>;

/** Result of the accept/clear — the currently accepted selection (null once cleared). */
export const acceptedFabQuoteResultSchema = z
  .object({ acceptedSelectionId: z.string().uuid().nullable() })
  .openapi('AcceptedFabQuoteResult');

export type AcceptedFabQuoteResult = z.infer<typeof acceptedFabQuoteResultSchema>;

/** Set which of the caller org's own team offers is forwarded to the client — or clear it. A
 *  non-null `offerId` forwards/switches to that offer (must belong to this project + the caller's
 *  org); `null` un-forwards. */
export const setFabForwardedOfferSchema = z
  .object({ offerId: z.string().uuid().nullable() })
  .strict()
  .openapi('SetFabForwardedOffer');

export type SetFabForwardedOfferInput = z.infer<typeof setFabForwardedOfferSchema>;

/** A quoting org's forwarded pick — which of its member offers it sends to the client. */
export const fabQuoteOrgSelectionSchema = z
  .object({
    id: z.string().uuid(),
    fabQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org that forwarded
    selectedOfferId: z.string().uuid().nullable(), // the forwarded member offer
    selectedByMembershipId: z.string().uuid().nullable(), // the admin who forwarded
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('FabQuoteOrgSelection');

export type FabQuoteOrgSelection = z.infer<typeof fabQuoteOrgSelectionSchema>;
