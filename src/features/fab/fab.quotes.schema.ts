import { CURRENCIES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * Fabrication-quote schemas (mirrors assembly.quotes.schema.ts). A quoting-side member submits
 * an OFFER for a fabrication project. Unlike assembly's free-form line ARRAY, a fab quote's
 * parameters are a FIXED, named set (the columns of the vendor-comparison sheet), so
 * `costBreakdown` is a keyed object. `subtotalAmount`/`totalAmount` are NOT accepted from the
 * client — the backend derives them from the breakdown.
 */

/**
 * The fixed fab cost parameters (rupees). CIF, per-unit cost, and the rollup rows (Total /
 * Subtotal / Grand Total) from the older sheet are NOT stored: they're derivable, so storing
 * them would let the displayed numbers drift from the atomic ones. `gstPct` is the GST rate.
 */
export const fabCostBreakdownSchema = z
  .object({
    pcbCost: z.number().nonnegative(), // PCB cost without freight
    freightShipping: z.number().nonnegative().default(0),
    insurance: z.number().nonnegative().default(0),
    antiDumpingDuty: z.number().nonnegative().default(0),
    margin: z.number().nonnegative().default(0),
    deliveryFee: z.number().nonnegative().default(0),
    platformFee: z.number().nonnegative().default(0),
    gstPct: z.number().min(0).max(100).default(18),
  })
  .strict()
  .openapi('FabCostBreakdown');

export type FabCostBreakdown = z.infer<typeof fabCostBreakdownSchema>;

/** Add / modify a fab offer. `currency` + `costBreakdown` describe the quote; the totals are
 *  priced server-side. `projectId`/org come from the path, the author from the caller. */
export const addFabQuoteSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    costBreakdown: fabCostBreakdownSchema,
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
    // 'vendor' for an org's own submitted price; a provider name (jlcpcb/…) for a fetched one.
    source: z.string(),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org (elecbits for API sources)
    quotedByMembershipId: z.string().uuid().nullable(), // the person (null for API / removed)
    currency: z.string(),
    costBreakdown: fabCostBreakdownSchema,
    subtotalAmount: z.number(), // rupees — Σ of the cost parameters
    totalAmount: z.number(), // rupees — subtotal + GST; converted to paise at checkout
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
  })
  .openapi('FabQuoteList');

export type FabQuoteList = z.infer<typeof fabQuoteListSchema>;

/** A forwarded quote as the CUSTOMER sees it: the quoting ORG + `source` (which provider/vendor)
 *  + the offer pricing, keyed by the tier-2 `selectionId` (the accept target). The vendor's
 *  internal fields (quote-sheet id, quoted-by-org id, author membership) are dropped — the org
 *  is surfaced as `quotedByOrg`. */
export const customerFabForwardedQuoteSchema = fabQuoteOfferSchema
  .omit({ fabQuoteId: true, quotedByOrgId: true, quotedByMembershipId: true })
  .extend({
    selectionId: z.string().uuid(),
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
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
