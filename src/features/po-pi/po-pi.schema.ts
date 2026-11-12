import {
  BOM_TYPES,
  PO_PI_STATUSES,
  PROJECT_TYPES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  quotePackagingSnapshotSchema,
  quoteUomSnapshotSchema,
} from '../boxbuild/boxbuild.quotes.schema.js';

/**
 * PO→PI approval schemas (see docs/po-pi-approval-flow.md). The PO/PI carry no independent price:
 * both are rendered LIVE from the project's currently-accepted offer, so the response nests a
 * light `quote` view rather than storing amounts on the agreement. Request + response are Zod so
 * the docs and TS types can't drift.
 *
 * Issuing a PO or PI takes NO body — the content is auto-generated from the accepted offer, and the
 * PO/PI documents themselves are generated backend-side later (the `*_document_key` columns are
 * reserved for that). Only the reject path carries input (a required reason).
 */

// --- Requests ---------------------------------------------------------------

/** Issue a PO (customer): the buyer selects which billing identity and (optionally) shipping
 *  address the PO is raised under. Both are validated to belong to the customer org and frozen
 *  onto the agreement (a PO is a formal document, so the parties are captured at issue time). Place
 *  of supply + buyer tax id are derived from the chosen billing profile, not passed in. */
export const issuePoSchema = z
  .object({
    // WHICH vendor this PO is raised to. Required, and validated against the project's accepted
    // quotes — never inferred from "whoever is accepted right now". Inferring it means a customer
    // whose acceptance changed since the page loaded gets a formal PO to a vendor they did not
    // choose, silently. Naming it turns that into a 409 (docs/23 §14).
    vendorOrgId: z.string().uuid(),
    billingProfileId: z.string().uuid(),
    shippingAddressId: z.string().uuid(),
    /**
     * Which of the org's own `purchase` terms this PO is raised under — an ID, never text, the
     * same way the billing profile and the shipping address are named. Different wording for one
     * project means creating a set and passing that id, not posting a document body here.
     *
     * REQUIRED, like the two ids above it: a PO is a formal commitment, and one issued under no
     * stated terms is a document nobody can point at later. An org with no terms yet cannot raise
     * a PO until it writes some — which is the intended consequence, not a side effect.
     *
     * Still no server-side default. Preselecting the org's default set is the form's job, exactly
     * as `defaultShipTo` prefills an address that is nonetheless sent explicitly — a silent
     * fallback would put wording nobody chose on a signed document.
     */
    buyerTermsId: z.string().uuid(),
    /**
     * When the buyer needs the goods. Optional — a PO is a valid commitment without one, and
     * demanding a date before the buyer has one would have them invent it.
     *
     * A calendar DATE, not a timestamp: a delivery is agreed on a day, and a timestamp would
     * carry a time nobody stated and a zone that can move the day across a border.
     *
     * Per agreement rather than per line. An order is delivered on a date; its lines do not
     * each arrive separately, and a PO repeating one date two hundred times is two hundred
     * chances for one of them to disagree.
     */
    requiredDeliveryDate: z.string().date().optional(),
  })
  .strict()
  .openapi('IssuePo');
export type IssuePoInput = z.infer<typeof issuePoSchema>;

/**
 * Issue a PI (vendor) — the mirror of `issuePoSchema` above, and deliberately so.
 *
 * The seller names which of its billing profiles the PI is issued under AND which address the
 * goods leave from; both are validated to belong to the vendor org, checked for completeness, and
 * frozen onto the agreement.
 *
 * `shipFromAddressId` is REQUIRED, which is a change: the PI used to take a billing profile, read
 * its tax id and discard everything else, so the document could not say who the seller was or
 * where the consignment originated. A PI is a tax-side document with two parties on it, and this
 * is the half that was missing.
 */
export const issuePiSchema = z
  .object({
    billingProfileId: z.string().uuid(),
    // A `shipping` or `registered` address of the vendor's. Not a `facility` — see
    // `findShipFromAddress` for why a building's address is not a dispatch origin.
    shipFromAddressId: z.string().uuid(),
    // One of the vendor's own `sales` terms. REQUIRED, and an id rather than text — see
    // `issuePoSchema` above for both reasons. Named for its side, like the seller snapshots
    // it lands in; `billingProfileId` and `shipFromAddressId` keep their names because the
    // frontend already sends them.
    sellerTermsId: z.string().uuid(),
    /**
     * When the vendor commits to delivering, typed before the PI is generated.
     *
     * TYPED, never derived. Computing it from `bom_quote_offers.lead_time_days` would print a
     * commitment nobody looked at on a document the vendor signs — and could not be done
     * uniformly anyway, since only component sourcing records a lead time at all.
     *
     * A separate field from the buyer's `requiredDeliveryDate`, not an echo of it: a PI that
     * repeated the buyer's own date back would read as an acceptance of it without being one.
     */
    committedDeliveryDate: z.string().date().optional(),
  })
  .strict()
  .openapi('IssuePi');
export type IssuePiInput = z.infer<typeof issuePiSchema>;

/** Respond to a PO (vendor) / PI (customer): accept or reject. `rejectionNote` is REQUIRED when
 *  rejecting, forbidden when accepting.
 *
 *  Kept as a plain object so each side can extend it before the refinement is applied — refining
 *  first produces a ZodEffects, which cannot be extended. */
const responseShape = {
  action: z.enum(['accept', 'reject']),
  rejectionNote: z.string().trim().min(1).max(2000).optional(),
};

const rejectionNoteRule = (v: { action: string; rejectionNote?: string }) =>
  v.action === 'reject' ? !!v.rejectionNote : !v.rejectionNote;
const rejectionNoteError = {
  message: 'Rejection Note is required when rejecting',
  path: ['rejectionNote'],
};

/** The VENDOR answers a PO, so there is no vendor to name — it is the caller. */
export const poResponseSchema = z
  .object(responseShape)
  .strict()
  .refine(rejectionNoteRule, rejectionNoteError)
  .openapi('PoResponse');
export type PoResponseInput = z.infer<typeof poResponseSchema>;

/** The CUSTOMER answers a PI, and a project can carry one agreement per vendor — so the response
 *  must name whose PI is being answered. Accepting sets `pi_accepted`, which unlocks payment, so
 *  picking one of several on the customer's behalf is the worst option available (docs/23 §17). */
export const piResponseSchema = z
  .object({ ...responseShape, vendorOrgId: z.string().uuid() })
  .strict()
  .refine(rejectionNoteRule, rejectionNoteError)
  .openapi('PiResponse');
export type PiResponseInput = z.infer<typeof piResponseSchema>;

/** List query for either side's paginated PO/PI list. */
export const poPiListQuerySchema = z.object({
  status: z.enum(PO_PI_STATUSES).optional(),
  // The kind of project the agreement is for.
  type: z.enum(PROJECT_TYPES).optional(),
  search: z.string().trim().optional().openapi({
    description:
      "Matches the project's name or description, the PO number or the PI number.",
  }),
  sort: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PoPiListQuery = z.infer<typeof poPiListQuerySchema>;

// --- Responses --------------------------------------------------------------

/**
 * One line of the accepted quote, the SAME shape for every project kind, so both portals draw one
 * table. Every key is always present; a kind that has nothing to say for one sends null rather
 * than leaving it out.
 *
 * Only QUOTED figures: a PO is raised on what the customer is charged, never the seller's cost.
 * `amount` is the line's own total — `quantity × unitCost`, rounded per line in the order the
 * subtotal is summed — so the rows add up to `subtotalAmount` (GST is the gap to `totalAmount`,
 * never a row).
 *
 * `uom`, `packaging` and `taxCode` are the line's own, frozen when it was priced. `description` is
 * the line's own words — on a component, what the customer wrote on the BOM, else the part's
 * catalogue description; on box build, the sub-line's own.
 * `leadTimeDays` is the seller's stated lead time, which only a component offer records; every
 * other kind quotes none, so it is null there. `make`, `msl`,
 * `lifecycleStatus`, `rohsStatus` and `reachStatus` describe a PART, so only component sourcing
 * fills them, and only where it knows them:
 *   - `make`, the part's manufacturer — the catalogue's, else the one written on the BOM;
 *   - `msl`, the moisture level's display name (`MSL 3`) — the seller's claim on the offer, else
 *     the catalogue's classification, because offers priced before the field existed state none;
 *   - the three statuses, the catalogue's, so null for a line that never resolved to a part.
 * Every row carries its own unit, packaging and tax code, box build included: its rows are the
 * sub-lines of a cost group, not the group itself, and a sub-line is priced per unit like any
 * other. `costGroup` is what says which group it was quoted under.
 */
export const poPiCostLineSchema = z
  .object({
    label: z.string(),
    quantity: z.number(),
    unitCost: z.number(), // major units, quoted
    amount: z.number(), // major units, quoted — quantity × unitCost
    amortization: z.boolean(),
    uom: quoteUomSnapshotSchema.nullable(),
    packaging: quotePackagingSnapshotSchema.nullable(),
    taxCode: z.string().nullable(),
    description: z.string().nullable(),
    leadTimeDays: z.number().int().nullable(),
    make: z.string().nullable(),
    msl: z.string().nullable(),
    lifecycleStatus: z.string().nullable(),
    rohsStatus: z.string().nullable(),
    reachStatus: z.string().nullable(),
    /*
     * The BUYER's own code for this part, and the part it names. Only component sourcing fills
     * them, and only where the buyer already recognises the part — null for everything else.
     *
     * Two fields rather than one, because they answer to different readers.
     *
     * `materialCode` is for the PAPER. It is frozen here with the rest of the line, so the
     * document keeps saying what it said when it was signed — and the middle of a code moves:
     * re-filing a part rewrites `RO-Oth-0000008` to `RO-Cap-0000008`. A PO that silently restated
     * itself afterwards would be a worse document, not a better one.
     *
     * `materialId` is for the MACHINE, and exists because of that same re-filing. Anything
     * resolving this line back to a part — receiving matching a label, stock finding what
     * arrived — must not match on the printed string, which is cosmetic at its family segment.
     * The id never moves. (Nor does the NUMBER, which is why there is one counter per org across
     * every family; the id is simply the direct answer.)
     */
    materialCode: z.string().nullable(),
    materialId: z.string().uuid().nullable(),
    /*
     * What the BUYER required of this part, carried from the BOM line.
     *
     * The other compliance fields on this line — `msl`, `rohsStatus`, `reachStatus` — are the
     * seller's claim or the catalogue's classification: what the part IS. These three are what
     * the customer ASKED for before anyone quoted: what it must be. A document that printed
     * them in one column could not tell a demand from an answer.
     *
     * Component sourcing only. The other three services have no BOM line to state them on, so
     * they are null and false there by construction, not by omission.
     */
    dateCodeMaxAgeMonths: z.number().int().nullable(),
    minShelfLifeRemainingPct: z.number().int().nullable(),
    cocRequired: z.boolean(),
    /**
     * The cost group this row sits under, as the RAW `line_kind` (`pcb_assembly`). Box build
     * only; null on the other three, which print a flat list.
     *
     * Box build is one level deeper than the other three: an offer holds group rows
     * (`boxbuild_quote_lines`, one per `line_kind`) and each holds its own cost breakdown. The
     * rows published are the sub-lines, so this is what lets a reader group them back under the
     * heading they were quoted beneath.
     *
     * Not called `category` because that word is taken twice over: box build's own schema uses
     * it for this concept, and component sourcing uses it for a LINE's part class (`Connector`).
     * A field that meant the cost group here and the part class there could not grow either.
     *
     * The raw enum rather than a display string, so a reader can group, filter and translate
     * without matching on English. The renderers title-case it.
     */
    costGroup: z.string().nullable(),
  })
  .openapi('PoPiCostLine');
export type PoPiCostLine = z.infer<typeof poPiCostLineSchema>;

/** The live view of the accepted offer the PO/PI represents — read from the project's quote sheet,
 *  never copied onto the agreement (§4.1 / §5). */
export const acceptedQuoteViewSchema = z
  .object({
    // The single offer behind this quote — NULL when the quote is not one offer. Fabrication
    // and assembly accept one offer per project, so it is always set for them; component
    // sourcing accepts per BOM line, so a vendor's quote is N accepted lines summed and there
    // is no one id to name (docs/23 §14).
    offerId: z.string().uuid().nullable(),
    vendorOrgId: z.string().uuid(),
    currency: z.string(),
    subtotalAmount: z.number(), // major units, the offer's currency (before GST)
    totalAmount: z.number(), // major units, the offer's currency
    costBreakdown: z.array(poPiCostLineSchema),
  })
  .openapi('AcceptedQuoteView');
export type AcceptedQuoteView = z.infer<typeof acceptedQuoteViewSchema>;

/** A member reference on an agreement (who issued/responded). `name` is null if the member's name
 *  is unset; the whole ref is null when that transition hasn't happened (or the member is gone). */
const membershipRefSchema = z.object({
  id: z.string().uuid(),
  name: z.string().nullable(),
});

/** A PO/PI agreement as returned: the handshake state + audit stamps + the live quote it's for.
 *  `quote` is null once the offer has been released (a terminal reject) — there's nothing to
 *  render then. The `*_document_key` fields are reserved for backend-generated PO/PI docs (null
 *  for now). */
export const poPiAgreementSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    // Both parties shown explicitly (not a single "counterparty"), so the SAME object serves the
    // customer and vendor views without its meaning flipping per face.
    customerOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // The PO's own number — `PO-2026-27-00023` — allocated from the BUYER's series when the PO
    // is issued, and kept when a rejected PO is raised again.
    poNumber: z.string().nullable(),
    // The PI's own number — `PI-2026-27-00007` — allocated from the SELLER's series at PI-issue,
    // and likewise kept across a re-issue. Null until the vendor issues the PI, and on every
    // agreement whose PI was issued before numbering existed.
    piNumber: z.string().nullable(),
    status: z.enum(PO_PI_STATUSES),
    poRejectionNote: z.string().nullable(),
    piRejectionNote: z.string().nullable(),
    poDocumentKey: z.string().nullable(),
    piDocumentKey: z.string().nullable(),
    /*
     * When the goods are wanted, and when they are promised. Two claims by two parties: the
     * buyer states the first before the PO is generated, the vendor the second before the PI.
     * `YYYY-MM-DD` — a delivery is agreed on a calendar day, so neither carries a time.
     */
    requiredDeliveryDate: z.string().nullable(),
    committedDeliveryDate: z.string().nullable(),
    // Party snapshots frozen at PO/PI issue (null until that step). `billingSnapshot`/
    // `shippingSnapshot` are the frozen buyer billing profile + shipping address.
    billingSnapshot: z.unknown().nullable(),
    shippingSnapshot: z.unknown().nullable(),
    // And the SELLER's half, frozen at PI-issue: the vendor's billing profile as it read that
    // day, and the address the goods leave from. Null until the PI is issued, and on every
    // agreement whose PI was issued before the PI carried a seller side at all.
    sellerBillingSnapshot: z.unknown().nullable(),
    sellerShipFromSnapshot: z.unknown().nullable(),
    // The terms each side printed, frozen from the `org_terms` set it chose. The whole row, so it
    // carries its own id — render it as-is; the content was sanitised when it was stored.
    buyerTermsSnapshot: z.unknown().nullable(),
    sellerTermsSnapshot: z.unknown().nullable(),
    // No separate tax id or place-of-supply fields: they are columns copied from these same
    // snapshots at issue (the tax ids from each billing snapshot, the place of supply from the
    // shipping one), kept for checkout to read off the row. Returned beside the snapshots they read
    // as a second source that could disagree, so the snapshots are the one the API carries.
    // Who fired each transition (null until it happens / member removed).
    issuedByMembership: membershipRefSchema.nullable(),
    poRespondedByMembership: membershipRefSchema.nullable(),
    piIssuedByMembership: membershipRefSchema.nullable(),
    piRespondedByMembership: membershipRefSchema.nullable(),
    poIssuedAt: z.string().datetime().nullable(),
    poRespondedAt: z.string().datetime().nullable(),
    piIssuedAt: z.string().datetime().nullable(),
    piRespondedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    quote: acceptedQuoteViewSchema.nullable(),
  })
  .openapi('PoPiAgreement');
export type PoPiAgreement = z.infer<typeof poPiAgreementSchema>;

/**
 * The generated PO or PI, ready to download.
 *
 * `downloadUrl` is a presigned S3 URL that expires in minutes — the signature IS the
 * authorization, so it is minted per request and never stored. `regenerated` says whether this
 * call rendered a new file or served the stored one; it is reported rather than hidden because
 * it is the one thing a caller cannot work out for itself, and it makes a staleness bug visible
 * from the outside.
 */
export const poPiGeneratedDocumentSchema = z
  .object({
    documentId: z.string().uuid(),
    downloadUrl: z.string().url(),
    // The same file signed to open in the page rather than download, for showing the stored PO
    // or PI in a viewer. Expires as quickly as `downloadUrl`.
    previewUrl: z.string().url(),
    filename: z.string(),
    regenerated: z.boolean(),
  })
  .openapi('PoPiGeneratedDocument');
export type PoPiGeneratedDocument = z.infer<typeof poPiGeneratedDocumentSchema>;

/** Which paper to generate — the `:kind` path param. */
export const poPiDocumentKindSchema = z.enum(['po', 'pi']);

/** Every agreement on one project, each carrying its own vendor's live quote. Empty when none has
 *  been raised — a project with no agreements is an ordinary state, not a missing resource. */
export const poPiAgreementListSchema = z
  .object({
    agreements: z.array(poPiAgreementSchema),
    /*
     * Which kind of project these agreements belong to. One value for the whole list, because
     * a project has one kind and the list is per project.
     *
     * Here rather than on each line of each agreement, where the readers used to infer it from
     * a `unitType` field that otherwise carried the unit. It decides whether a row is a bought
     * PART or work performed — two words on the paper and on screen — and no property of a row
     * can answer that: an `other` BOM line has no make, no MSL and no part code, exactly like a
     * service line. The resolver already reads the kind to pick a quote source, so it costs
     * nothing to say.
     */
    projectType: z.enum(PROJECT_TYPES),
    /*
     * Which kind of BOM, on a sourcing project. Null on the other three, which have none.
     *
     * Needed beside `projectType` because that alone cannot name what is listed: all three BOM
     * kinds are `component_sourcing`, but only an electrical BOM holds components — a mechanical
     * BOM holds parts and an `other` BOM holds items somebody typed.
     */
    bomType: z.enum(BOM_TYPES).nullable(),
  })
  .openapi('PoPiAgreementList');
export type PoPiAgreementList = z.infer<typeof poPiAgreementListSchema>;

/** One agreement as a LIST row: the handshake state + the project summary + both orgs. */
export const poPiListItemSchema = z
  .object({
    id: z.string().uuid(),
    poNumber: z.string().nullable(),
    piNumber: z.string().nullable(),
    status: z.enum(PO_PI_STATUSES),
    project: z.object({
      id: z.string().uuid(),
      type: z.enum(PROJECT_TYPES),
      // Which kind of BOM a sourcing project holds (electrical, mechanical or other), as the
      // project list returns it. Sent on component sourcing only; absent on every other type.
      bomType: z.enum(BOM_TYPES).optional(),
      name: z.string(),
    }),
    // Both orgs shown explicitly (not a single "counterparty"), consistent with the detail view.
    customerOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    // Which of those two the READING org is: it issued the PO, or it answers one. Constant on a
    // portal tree, where the face already decides it.
    side: z.enum(['customer', 'vendor']),
    poIssuedAt: z.string().datetime().nullable(),
    poRespondedAt: z.string().datetime().nullable(),
    piIssuedAt: z.string().datetime().nullable(),
    piRespondedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('PoPiListItem');
export type PoPiListItem = z.infer<typeof poPiListItemSchema>;

/** A page of PO/PI list items + the paging envelope. */
export const poPiListSchema = z
  .object({
    items: z.array(poPiListItemSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('PoPiList');
export type PoPiList = z.infer<typeof poPiListSchema>;
