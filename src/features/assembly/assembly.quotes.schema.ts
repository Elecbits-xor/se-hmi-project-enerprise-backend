import { ASSEMBLY_QUOTE_SOURCES, CURRENCIES } from '../../shared/constants/constants.js';
import { moneyInputSchema, moneySchema } from '../../shared/helpers/money.js';
import { taxCodeField } from '../../shared/helpers/tax-code.js';
import { z } from '../../shared/zod.js';

/**
 * Assembly-quote schemas (see docs/14). A quoting-side member (platform staff today, vendor
 * later) submits an OFFER for an assembly project. `subtotal`/`total` are NOT accepted from the
 * client — the backend computes them from the cost lines.
 *
 * Money on a SUB-LINE is a 2dp decimal STRING: the lines live inside jsonb, and a float does not
 * survive multiplying and summing them exactly. The offer HEADER keeps its existing `number`
 * (rupees) contract, which checkout and PO/PI already read by name — the service computes it in
 * paise and emits it once, so nothing accumulates in floating point.
 */

/**
 * The UOM and packaging a sub-line is priced in, as returned: snapshots frozen at save time,
 * not live lookups. Renaming a unit in the catalogue must not change what an already-issued
 * quote says.
 */
const uomSnapshotSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    symbol: z.string(),
    category: z.string(),
  })
  .openapi('AssemblyQuoteUomSnapshot');

const packagingSnapshotSchema = z
  .object({ id: z.string().uuid(), code: z.string(), name: z.string() })
  .openapi('AssemblyQuotePackagingSnapshot');

/**
 * One cost line as the frontend SENDS it.
 *
 * Ids in, snapshots out: the client picks from the global lists and sends only the id, and the
 * service resolves each one and freezes code/name/symbol onto the stored line. Accepting the
 * snapshot itself would let a caller print a unit the catalogue never had.
 *
 * `sourcedUnitCost` is the only money accepted — `landedUnitCost` and `quotedUnitPrice` are
 * derived on save and would be ignored if sent.
 */
const costLineInputSchema = z
  .object({
    uomId: z.string().uuid(),
    packagingId: z.string().uuid().nullable().default(null),
    label: z.string().trim().min(1).max(200), // e.g. "220 placements/board"
    quantity: z.number().int().positive().max(1_000_000_000),
    sourcedUnitCost: moneyInputSchema,
    /*
     * Markup on the landed cost in bps (1500 = 15%), PER SUB-LINE. An offer mixes supplies a
     * vendor marks up differently — the Balwaan trace priced BOM, bare boards and PCBA labour
     * in one offer — so a single offer-level rate could not express what is actually quoted.
     *
     * Floor only: 100% markup (10000) is ordinary, but a negative markup is a discount, which
     * this schema deliberately does not model.
     */
    marginBps: z.number().int().min(0).max(1_000_000).default(0),
    // SAC (services) or HSN (goods) for THIS sub-line — an assembly offer can mix both.
    taxCode: taxCodeField.nullable().default(null),
    // A one-time cost (setup, a stencil) rather than a per-unit one. Informational: the server
    // still multiplies by quantity, so charging once means a quantity of 1.
    amortization: z.boolean().default(false),
    // `description`, not `note`: the OFFER has a `note` of its own, and two fields a word apart
    // at different levels is how someone writes to the wrong one.
    description: z.string().trim().max(500).optional(),
  })
  .strict()
  .openapi('AssemblyCostLineInput');

export type AssemblyCostLineInput = z.infer<typeof costLineInputSchema>;

/** One cost line as the VENDOR gets it back: the whole chain, sourced through quoted, so the
 *  seller can see the buyer's number without recomputing it. */
const costLineSchema = z
  .object({
    uom: uomSnapshotSchema,
    packaging: packagingSnapshotSchema.nullable(),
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
  .openapi('AssemblyQuoteCostLine');

/** Add / modify an offer. `currency` + `boardsCount` describe the quote; `costBreakdown` is
 *  priced server-side. `projectId`/org come from the path, the author from the caller. */
export const addAssemblyQuoteSchema = z
  .object({
    currency: z.enum(CURRENCIES),
    boardsCount: z.number().int().positive(),
    note: z.string().trim().max(2000).optional(),
    /*
     * One tax rate for the whole offer, in basis points (1800 = 18%). The bounds only keep it a
     * real percentage (0–100%); they cannot tell 18 bps from a mistyped 18%, so a client must
     * always send basis points.
     *
     * Defaults to 0 rather than to a GST slab: the server has no business assuming a rate, and
     * an offer written before this field existed reads back exactly as it was quoted. The
     * vendor's form is what opens at 18%.
     */
    taxRateBps: z.number().int().min(0).max(10000).default(0),
    costBreakdown: z.array(costLineInputSchema).min(1).max(100),
  })
  .strict()
  .openapi('AddAssemblyQuote');

export type AddAssemblyQuoteInput = z.infer<typeof addAssemblyQuoteSchema>;

/** An offer as returned to the SELLING side. Header money is in rupees (major units) as quoted;
 *  the assembly checkout contributor converts to paise. `costBreakdown` is the PRICED lines —
 *  not the ones submitted: each carries its frozen unit and the derived landed and quoted unit
 *  prices. The customer gets `customerForwardedQuoteSchema` instead, which carries no cost. */
export const assemblyQuoteOfferSchema = z
  .object({
    id: z.string().uuid(),
    assemblyQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    // 'vendor' for an org's own price, 'ghp' for GHP's instant price, 'offline_vendor' for
    // elecbits' mirror of a price one of its vendors quoted.
    source: z.enum(ASSEMBLY_QUOTE_SOURCES),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org that authored it
    quotedByMembershipId: z.string().uuid().nullable(), // the person (null if since removed)
    currency: z.string(),
    boardsCount: z.number().int(),
    costBreakdown: z.array(costLineSchema), // the priced lines, full chain
    // Rupees, as a number — the header's existing contract, read by checkout and PO/PI.
    subtotalAmount: z.number(), // Σ quantity × quotedUnitPrice
    taxRateBps: z.number().int(), // one rate on the whole offer
    taxAmount: z.number(), // subtotal × rate, rounded once
    totalAmount: z.number(), // subtotal + tax
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('AssemblyQuoteOffer');

export type AssemblyQuoteOffer = z.infer<typeof assemblyQuoteOfferSchema>;

/** An offer as the LIST returns it: the quoting org and the author's membership are each
 *  resolved to `{ id, name }` (member name null if unset; the whole membership null if the
 *  member has since been removed) so the owner sees who quoted without a second lookup. */
export const assemblyQuoteOfferWithMemberSchema = assemblyQuoteOfferSchema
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
  .openapi('AssemblyQuoteOfferWithMember');

export type AssemblyQuoteOfferWithMember = z.infer<
  typeof assemblyQuoteOfferWithMemberSchema
>;

/** A quoting org's own offers on a project (its team's + the owner's), plus which offer it has
 *  currently forwarded to the client (`forwardedOfferId`, null if none yet) — the list an
 *  admin/owner reads to pick one to forward. */
export const assemblyQuoteListSchema = z
  .object({
    offers: z.array(assemblyQuoteOfferWithMemberSchema),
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
  .openapi('AssemblyQuoteList');

export type AssemblyQuoteList = z.infer<typeof assemblyQuoteListSchema>;

/** Set which of the caller org's own team offers is forwarded to the client — or clear it. A
 *  non-null `offerId` forwards/switches to that offer (which must belong to this project and the
 *  caller's org); `null` un-forwards (clears the org's pick). */
export const setForwardedOfferSchema = z
  .object({
    offerId: z.string().uuid().nullable(),
  })
  .strict()
  .openapi('SetForwardedOffer');

export type SetForwardedOfferInput = z.infer<typeof setForwardedOfferSchema>;

/**
 * One cost line as the BUYER sees it.
 *
 * `quantity × quotedUnitPrice === quotedAmount` exactly, because the markup was applied to the
 * unit on save — that multiply-out is the check a buyer actually performs.
 *
 * Absent by design: `sourcedUnitCost`, `landedUnitCost`, `marginBps`. Those are the seller's buy
 * price and its markup, and disclosing them to the buyer is the bug this shape exists to close
 * (note 62 §4).
 */
export const customerAssemblyCostLineSchema = z
  .object({
    uom: uomSnapshotSchema,
    packaging: packagingSnapshotSchema.nullable(),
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
  .openapi('CustomerAssemblyCostLine');

export type CustomerAssemblyCostLine = z.infer<typeof customerAssemblyCostLineSchema>;

/**
 * A forwarded quote as the CUSTOMER sees it: the quoting ORG (not its internal member), the
 * offer's price, and `selectionId` — the tier-2 org selection the customer accepts.
 *
 * Written out field by field rather than `.omit()`-ed off the vendor shape ON PURPOSE. The omit
 * form stripped only the internal IDS, which meant the whole `costBreakdown` went across with
 * the vendor's `unitCost` in it — and the only reason a vendor could charge a markup at all was
 * to type it as its own cost line, so "Elecbits margin 15%" was itemised in front of the
 * customer. An omit list is a denylist: every field added to the vendor schema later would have
 * appeared here too, silently. An allowlist fails the other way — a new field stays invisible
 * until someone publishes it deliberately.
 *
 * `subtotalAmount` / `totalAmount` stay: those ARE the price.
 */
export const customerForwardedQuoteSchema = z
  .object({
    id: z.string().uuid(),
    selectionId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    currency: z.string(),
    boardsCount: z.number().int(),
    costBreakdown: z.array(customerAssemblyCostLineSchema),
    // The price, the tax on it and what is owed. All three ARE the price, so all three cross.
    subtotalAmount: z.number(),
    taxRateBps: z.number().int(),
    taxAmount: z.number(),
    totalAmount: z.number(),
    note: z.string().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('CustomerForwardedQuote');

export type CustomerForwardedQuote = z.infer<typeof customerForwardedQuoteSchema>;

/** The customer's view of a project's quotes: every quoting org's forwarded offer (one per org),
 *  plus which selection (if any) the customer has already accepted. */
export const customerQuoteListSchema = z
  .object({
    acceptedSelectionId: z.string().uuid().nullable(),
    quotes: z.array(customerForwardedQuoteSchema),
  })
  .openapi('CustomerQuoteList');

export type CustomerQuoteList = z.infer<typeof customerQuoteListSchema>;

/** The customer's quote decision — accept one forwarded quote, or clear it. `selectionId` is a
 *  tier-2 org selection id (from the compare list); non-null accepts it, `null` un-selects. */
export const setAcceptedQuoteSchema = z
  .object({ selectionId: z.string().uuid().nullable() })
  .strict()
  .openapi('SetAcceptedQuote');

export type SetAcceptedQuoteInput = z.infer<typeof setAcceptedQuoteSchema>;

/** Result of the accept/clear — the currently accepted selection (null once cleared). */
export const acceptedQuoteResultSchema = z
  .object({ acceptedSelectionId: z.string().uuid().nullable() })
  .openapi('AcceptedQuoteResult');

export type AcceptedQuoteResult = z.infer<typeof acceptedQuoteResultSchema>;

/** A quoting org's forwarded pick — which of its member offers it sends to the client. */
export const assemblyQuoteOrgSelectionSchema = z
  .object({
    id: z.string().uuid(),
    assemblyQuoteId: z.string().uuid(),
    projectId: z.string().uuid(),
    quotedByOrgId: z.string().uuid(), // the vendor/platform org that forwarded
    selectedOfferId: z.string().uuid().nullable(), // the forwarded member offer
    selectedByMembershipId: z.string().uuid().nullable(), // the admin who forwarded
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('AssemblyQuoteOrgSelection');

export type AssemblyQuoteOrgSelection = z.infer<typeof assemblyQuoteOrgSelectionSchema>;
