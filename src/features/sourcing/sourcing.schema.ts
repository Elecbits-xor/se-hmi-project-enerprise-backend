import {
  ALTERNATE_SUGGESTIONS,
  BOM_TYPES,
  CURRENCIES,
  DEFAULT_BOM_TYPE,
  DEFAULT_PAYMENT_TERM,
  ENRICHMENT_STATUSES,
  OFFER_FLAGS,
  OFFER_REASONS,
  COMPONENT_CATEGORY_SOURCES,
  OFFER_SOURCES,
  PAYMENT_TERMS,
  PO_PI_STATUSES,
  PRODUCTION_STAGES,
  SOURCING_STAGE_STATES,
  RFQ_RECIPIENT_STATUSES,
  SOURCING_JOURNEY_EVENT_CODES,
  SOURCING_JOURNEY_STEPS,
  SOURCING_SELLER_VIEW_STAGES,
  SOURCING_TIMELINE_STAGES,
} from '../../shared/constants/constants.js';
import { referencedProjectIdField } from '../project-references/project-references.schema.js';
import { z } from '../../shared/zod.js';
import {
  projectCustomerSchema,
  withProjectOrigin,
} from '../projects/project-parties.schema.js';

/**
 * The conditional groups of a project. Extracted so the request schema (validating
 * input) and the response schema (documenting the stored jsonb) share one shape and
 * can't drift. Each is stored as a jsonb column in sourcing_projects.
 */
const certificationSchema = z.discriminatedUnion('required', [
  z.object({ required: z.literal(false) }),
  z.object({ required: z.literal(true), type: z.array(z.string()).min(1) }),
]);

const productionSchema = z.discriminatedUnion('stage', [
  z.object({
    stage: z.literal(PRODUCTION_STAGES[0]), // 'ongoing'
    targetCost: z.object({
      amount: z.number().positive(),
      currency: z.enum(CURRENCIES),
    }),
    annualVolume: z.number().int().min(0),
  }),
  z.object({
    stage: z.literal(PRODUCTION_STAGES[1]), // 'new_project'
    annualVolumeProjection: z.number().int().min(0),
  }),
]);

const alternateSchema = z.discriminatedUnion('acceptable', [
  z.object({ acceptable: z.literal(false) }),
  z.object({
    acceptable: z.literal(true),
    suggestion: z.enum(ALTERNATE_SUGGESTIONS),
  }),
]);

const paymentTermsSchema = z.literal(PAYMENT_TERMS);

/**
 * Create a component-sourcing project. Several fields are conditional — modelled
 * with discriminated unions and stored as jsonb in sourcing_projects. The BOM must
 * already be uploaded; `bomFileIds` links them to this project.
 */
export const createProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    /*
     * Which kind of BOM this is. Defaults to `electrical`, so every existing caller keeps working
     * unchanged — and an electronic BOM, which is all this endpoint used to accept, needs no new
     * field. `mechanical` and `other` are quoted by a vendor rather than looked up at DigiKey.
     */
    bomType: z.enum(BOM_TYPES).default(DEFAULT_BOM_TYPE),
    /*
     * How many boards this BOM builds. Required for an `electrical` BOM, where every line quantity
     * is PER BOARD and gets multiplied by this; meaningless for `mechanical` and `other`, where a
     * line quantity is just how many of the thing you want.
     *
     * Optional here and enforced by the refine below, rather than two create schemas: the field is
     * conditional on one value of one other field, which is a refinement, not a different request.
     */
    boardsCount: z.number().int().positive().optional(),
    description: z.string().trim().optional(),
    // One or more already-uploaded BOMs to attach to this project (many BOMs -> one
    // project). Each must belong to the org and not already be linked elsewhere.
    bomFileIds: z.array(z.string().uuid()).min(1).max(5),
    certification: certificationSchema.default({ required: false }),
    production: productionSchema,
    preferredPaymentTerms: paymentTermsSchema.default(DEFAULT_PAYMENT_TERM),
    alternate: alternateSchema.default({ acceptable: true, suggestion: 'by_elecbits' }),
    /*
     * Optionally link the new project to one the caller already owns (docs/43 §8). A convenience
     * on top of `POST /projects/:projectId/references`, not a second way of doing it — both call
     * the same service.
     *
     * Validated BEFORE the project is created, so naming a project you do not own is a 404 and
     * not a project you did not ask for.
     */
    referencedProjectId: referencedProjectIdField,
  })
  /*
   * Only an electrical BOM must state its board count. Refused rather than defaulted, because a
   * silent 1 on an electronic project would under-order every line by the real board count — the
   * quantities would look plausible and be wrong.
   */
  .refine((v) => v.bomType !== 'electrical' || v.boardsCount !== undefined, {
    message: 'boardsCount is required for an electrical BOM',
    path: ['boardsCount'],
  });

export type CreateProjectInput = z.infer<typeof createProjectSchema>;

/**
 * A persisted project as returned to the caller. The conditional groups reuse the
 * request sub-schemas, so the documented response matches exactly what was stored.
 */
export const projectSchema = z
  .object({
    id: z.string().uuid(),
    // Who owns the project and who there created it — see ProjectCustomer.
    customer: projectCustomerSchema,
    name: z.string(),
    bomType: z.enum(BOM_TYPES),
    // Always a real number. On a `mechanical` or `other` project it reads 1 and means nothing —
    // do not render "1 board" for a consumables order.
    boardsCount: z.number().int(),
    description: z.string().nullable(),
    preferredPaymentTerms: paymentTermsSchema,
    certification: certificationSchema,
    production: productionSchema,
    alternate: alternateSchema,
    /*
     * The BOM files attached to this project (bom_files.project_id), oldest first — each with its
     * name and size, so a screen can list them without a read of its own. A BOM file's `id` is
     * also its document id, so it downloads through the documents route of whichever tree reads.
     */
    bomFiles: z.array(
      z.object({
        id: z.string().uuid(),
        filename: z.string(),
        filesize: z.number().int(), // bytes
      }),
    ),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Project');

// The project as its owner reads it on the customer tree: plus where it was copied from.
export const ownProjectSchema = withProjectOrigin(projectSchema).openapi('OwnProject');

// --- Quotations (read model) -----------------------------------------------

// Re-used rather than redeclared: a unit is a unit and a packaging form is a packaging form,
// whichever service froze them, and a second definition is a second thing to keep in step.
import {
  quotePackagingSnapshotSchema,
  quoteUomSnapshotSchema,
} from '../boxbuild/boxbuild.quotes.schema.js';

/*
 * What the CUSTOMER sees of an offer. Built field by field as an ALLOWLIST, and it has to stay
 * one: the previous version published `unitPrice` (what Elecbits pays), `source` (which
 * distributor it was bought from) and `priceBreaks` (that distributor's entire tier table). The
 * buy price, labelled with the supplier.
 *
 * Three fields are gone and none of them can come back by accident, because nothing here is
 * derived from the row — an `.omit()` list would be a denylist, and the next column added to
 * `bom_quote_offers` would publish itself.
 *
 *   unitPrice   -> replaced by `quotedUnitPrice`, the landed-and-marked-up figure
 *   source      -> `quotedByOrg` already says whose offer it is; `source` said where we buy
 *   priceBreaks -> the distributor's cost curve, from which the margin is trivially recoverable
 *
 * What stays is what a buyer needs to DECIDE: availability, minimum, packaging and lead time.
 * None of those is a price, and PO/PI already publishes packaging and lifecycle deliberately.
 */
const quoteOfferSchema = z
  .object({
    id: z.string().uuid(), // this frozen offer's id — the handle for manual selection
    // WHOSE offer this is — the vendor standing behind the price, which is what gives the
    // comparison grid its columns. Two vendors' cells on the same line are otherwise
    // indistinguishable. It does NOT name where the vendor sourced the part.
    quotedByOrg: z.object({ id: z.string().uuid(), name: z.string() }),
    reason: z.enum(OFFER_REASONS).nullable(), // null = priced
    currency: z.string().nullable(),
    // What the customer pays per unit: the sourced price landed (freight, insurance, duty,
    // surcharge, inland) and marked up. Null only on an offer that carries no price at all.
    quotedUnitPrice: z.number().nullable(),
    // The real order qty this offer was quoted against (per-board qty × board count).
    quantity: z.number().int(),
    // The qty this offer was priced at — usually `quantity`, but bumped to the
    // variation's MOQ when the order was below it (see the qty_bumped_to_moq flag).
    adjustedQty: z.number().int().nullable(),
    stock: z.number().int().nullable(),
    moq: z.number().int().nullable(),
    /* What is being supplied, in the same vocabulary the other three services use. None of
     * this is commercially sensitive — it is what the buyer needs to know they are getting the
     * right thing in the right form. */
    uom: quoteUomSnapshotSchema.nullable(),
    packaging: quotePackagingSnapshotSchema.nullable(),
    /** The supplier's own wording for the variation — "Cut Tape (CT)", "Digi-Reel®". Kept
     *  beside the snapshot because a distributor's variation names do not all exist in a
     *  catalogue, and the one the price was frozen against should never be lost. */
    supplierPackaging: z.string().nullable(),
    /** HSN / SAC for this line. */
    taxCode: z.string().nullable(),
    /** What is actually being supplied — set by a vendor quoting an alternate part. */
    description: z.string().nullable(),
    leadTimeDays: z.number().int().nullable(),
    // Caveats on an otherwise-priced offer; empty = clean. Distinct from `reason`.
    flags: z.array(z.enum(OFFER_FLAGS)),
    isSelected: z.boolean(),
  })
  .openapi('QuoteOffer');

/**
 * Our category for a line's part: what it is filed under when it becomes inventory, and where that
 * came from. Any of them may be set by hand on the line until the part is in inventory.
 */
export const componentCategorySchema = z
  .object({
    code: z.string(), // "Dio"
    name: z.string(), // "Diode"
    source: z.enum(COMPONENT_CATEGORY_SOURCES), // "manual" when the org chose it
  })
  .openapi('ComponentCategory');

/** Body of PUT /lines/:lineId/category: the category chosen by hand for the line's part. */
export const setLineCategorySchema = z
  .object({ categoryId: z.string().uuid() })
  .strict()
  .openapi('SetLineCategoryRequest');
export type SetLineCategoryInput = z.infer<typeof setLineCategorySchema>;

export const setLineCategoryResponseSchema = z
  .object({
    lineId: z.string().uuid(),
    materialCategory: componentCategorySchema,
  })
  .openapi('SetLineCategoryResponse');

/** One line in a generate-codes result, named by where it sits on the BOM. */
const materialCodeLineSchema = z
  .object({ lineId: z.string().uuid(), position: z.number().int() })
  .openapi('MaterialCodeLine');

/**
 * What a generate-codes run did, line by line rather than as one total.
 *
 * The three ways a line can be left alone are separate arrays rather than one `skipped` count,
 * because each asks something different of whoever reads it: a line that already had a code
 * needs nothing, a line with no MPN cannot be minted at all until name-only identity exists,
 * and a line awaiting a category is waiting on them.
 */
export const generateMaterialCodesResponseSchema = z
  .object({
    projectId: z.string().uuid(),
    total: z.number().int(),
    minted: z.array(materialCodeLineSchema.extend({ materialCode: z.string() })),
    alreadyHadCode: z.number().int(),
    skippedNoMpn: z.array(materialCodeLineSchema),
    needsCategory: z.array(materialCodeLineSchema),
  })
  .openapi('GenerateMaterialCodesResponse');

/*
 * Exported because the VENDOR quoting lines reuse it: a part has to read the same on both sides
 * of one quote. Only the shape is shared — the buyer's own line-level category and material code
 * are separate fields, and the vendor row selects neither.
 */
export const quoteComponentSchema = z
  .object({
    id: z.string().uuid(),
    mpn: z.string(),
    manufacturer: z.string(),
    primarySource: z.enum(OFFER_SOURCES).nullable(), // distributor the data came from
    description: z.string().nullable(),
    detailedDescription: z.string().nullable(),
    category: z.string().nullable(), // the distributor's own words, e.g. "Zener Diodes"
    // Our category: what the part is filed under when it becomes inventory. The one chosen by
    // hand on this line when there is one, else worked out from the distributor's category.
    materialCategory: componentCategorySchema,
    datasheetUrl: z.string().nullable(),
    imageUrl: z.string().nullable(),
    productUrl: z.string().nullable(),
    lifecycleStatus: z.string().nullable(),
    rohsStatus: z.string().nullable(),
    eccn: z.string().nullable(),
    htsusCode: z.string().nullable(),
  })
  .openapi('QuoteComponent');

const quotationLineSchema = z
  .object({
    id: z.string().uuid(),
    position: z.number().int(), // 0-based line order in the BOM file
    // Null on a material line with no part number — read `itemName` instead.
    rawMpn: z.string().nullable(),
    // WHAT the item is ("Resistor", "COUPLING"), as against which exact one (`rawMpn`) or to
    // what spec (`descriptionHint`). Null on older lines and wherever the customer did not type
    // one; required at creation only for mechanical and other-material BOMs.
    itemName: z.string().nullable(),
    // The unit and form the customer ASKED in. Null means unstated, which for an electronic
    // line conventionally means pieces. Compare against each offer's own `uom`, which is what
    // the vendor actually quoted in — they are allowed to differ, and a difference matters.
    uom: quoteUomSnapshotSchema.nullable(),
    packaging: quotePackagingSnapshotSchema.nullable(),
    manufacturerHint: z.string().nullable(), // the BOM's manufacturer hint
    descriptionHint: z.string().nullable(), // the BOM's description hint
    designatorHint: z.string().nullable(), // the BOM's reference designators (e.g. "R1, R2")
    quantity: z.number().int(),
    status: z.enum(ENRICHMENT_STATUSES),
    error: z.string().nullable(),
    /**
     * YOUR OWN code for this part, when it is already in your material master — matched on the
     * MPN, scoped to your org.
     *
     * Null means you do not stock it. A code means you do, EVEN AT ZERO STOCK: this matches the
     * material master, never a stock level, so it answers "do we already have a code for this?"
     * rather than "do we have any?".
     *
     * Customer-side only. The vendor quoting screens are a different shape entirely and never
     * carry it, so one org's codes cannot reach another's.
     */
    materialCode: z.string().nullable(),
    // The line's category: the same as `component.materialCategory` for a sourced part, and for a
    // mechanical or other-material line (no catalogue part) the one its BOM's kind gave it or a
    // person chose. Null for a line with neither yet.
    materialCategory: componentCategorySchema.nullable(),
    component: quoteComponentSchema.nullable(), // null until sourced
    offers: z.array(quoteOfferSchema), // one per provider; empty until settled
  })
  .openapi('QuotationLine');

const quotationProgressSchema = z
  .object({
    pending: z.number().int(),
    fetching: z.number().int(),
    sourced: z.number().int(),
    no_source: z.number().int(),
    failed: z.number().int(),
    /**
     * Lines being priced on the copy of this project, not by the enrichment worker (note 40).
     *
     * In flight, like `pending` and `fetching` — a vendor really is quoting them — so a UI
     * showing "N remaining" should count it with those, not with the settled statuses.
     */
    awaiting_quote: z.number().int(),
    total: z.number().int(),
  })
  .openapi('QuotationProgress');

export const quotationsResponseSchema = z
  .object({
    progress: quotationProgressSchema,
    lines: z.array(quotationLineSchema),
  })
  .openapi('Quotations');

// --- Quote acceptance ------------------------------------------------------

/**
 * Accept (or clear, with `offerId: null`) vendors' forwarded quotes across BOM lines.
 *
 * Project-scoped and bulk, because the customer's action is "source these lines from this
 * vendor" — one button over a whole column of the grid. Sending it as N per-line calls would be
 * N transactions, and a failure partway leaves the project accepted across two vendors, which v1
 * has no PO, order or checkout for. One line is simply an array of one.
 */
/**
 * What a customer may change on a project that has not been sent out yet.
 *
 * One body, one transaction, because that is how the change is actually made: open the project,
 * strike what you are not buying, fix the quantities, rename it, then share. Applying that in
 * pieces leaves a project half-shaped, and the window it sits in half-shaped is exactly the
 * window it might be shared in.
 *
 * Files are NOT here. A BOM is added with the upload endpoint and attached to the project, and
 * removed with the upload delete — which takes its line items with it, because
 * `documents -> bom_files -> bom_line_items` cascade. Managing them from two places would mean
 * two sets of rules for the same rows.
 *
 * Every field is optional and at least one must be present — a PATCH that changes nothing is
 * almost always a client bug, and answering 200 would hide it.
 */
export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    /** Per-board quantities, matching what `bom_line_items.quantity` stores. */
    lines: z
      .array(
        z.object({
          lineId: z.string().uuid(),
          quantity: z.number().int().min(1).max(1_000_000),
        }),
      )
      .max(2000)
      .optional(),
    removeLineIds: z.array(z.string().uuid()).max(2000).optional(),
    /**
     * BOMs to attach, by id — uploaded already through the BOM upload endpoint, and not on
     * any project yet. Their `updated_bom` rows become line items.
     *
     * Here rather than on an endpoint of its own because it is part of the same sitting:
     * strike the old file's lines, delete it, attach the new one. Two calls would leave a
     * window in which the project has neither.
     */
    bomFileIds: z.array(z.string().uuid()).min(1).max(20).optional(),
  })
  .refine((v) => Object.values(v).some((field) => field !== undefined), {
    message: 'Nothing to update',
  })
  .refine(
    (v) => {
      // Editing and removing the same line in one call has no defensible meaning, and the answer
      // would depend on the order the repository happened to apply them in.
      const edited = new Set((v.lines ?? []).map((l) => l.lineId));
      return !(v.removeLineIds ?? []).some((id) => edited.has(id));
    },
    { message: 'A line cannot be updated and removed in the same request' },
  );

export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

export const setSelectionsSchema = z
  .object({
    selections: z
      .array(
        z
          .object({
            lineId: z.string().uuid(),
            offerId: z.string().uuid().nullable(), // null un-accepts that line
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict()
  .openapi('SetSelections');

/** A line the accept could not apply, and why — reported rather than thrown, so one bad line
 *  does not reject a whole column. */
const skippedSelectionSchema = z
  .object({
    lineId: z.string().uuid(),
    // The offer was never forwarded by the org that owns it, or the line has no quote at all.
    reason: z.enum(['OFFER_NOT_FORWARDED', 'LINE_NOT_QUOTED', 'LINE_LOCKED']),
  })
  .openapi('SkippedSelection');

export const selectionsResultSchema = z
  .object({
    applied: z.array(
      z.object({
        lineId: z.string().uuid(),
        // The forwarded selection now accepted for the line; null once un-accepted.
        selectionId: z.string().uuid().nullable(),
      }),
    ),
    skipped: z.array(skippedSelectionSchema),
  })
  .openapi('SelectionsResult');

export type SetSelectionsInput = z.infer<typeof setSelectionsSchema>;

/**
 * What each vendor's accepted lines come to — the roll-up read before raising any PO, and the
 * figure each PO and checkout will carry.
 *
 * `totals` is a LIST per vendor, one entry per currency. A vendor is held to a single currency on
 * a project, so it normally has exactly one entry; more than one means that rule was broken before
 * it was enforced, and the read says so rather than summing across currencies.
 */
export const vendorTotalsSchema = z
  .object({
    projectId: z.string().uuid(),
    vendors: z.array(
      z.object({
        vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
        lineCount: z.number().int(),
        // Decimal strings throughout — no float rounding in transit.
        totals: z.array(
          z.object({
            currency: z.string(),
            /** The quoted lines summed, before tax. */
            subtotal: z.string(),
            /** IGST, at each line's own rate. A BOM spans tariff headings, so there is no
             *  single rate that could be reported here instead. */
            taxAmount: z.string(),
            /** `subtotal + taxAmount` — what the customer actually pays. */
            total: z.string(),
          }),
        ),
      }),
    ),
  })
  .openapi('VendorTotals');

/**
 * One stop on a timeline rail. `at` is when the stage was reached — null while it is pending or
 * skipped, and also when the record that completed it carries no timestamp of its own.
 */
const timelineStopSchema = <T extends z.ZodTypeAny>(stage: T) =>
  z.object({
    stage,
    state: z.enum(SOURCING_STAGE_STATES),
    at: z.string().datetime().nullable(),
  });

/**
 * One thing that happened (or is still to) under a tracker step. `done: false` is a step not
 * reached yet — an awaited quote, an instalment due — so it has no `at`. `amount` is integer
 * paise in `currency`. `reference` is the document number the event is about (PO, PI, order,
 * shipment, inward, GRN, IQC task, NCR or stock posting); `detail` and `location` are free text
 * from the record (carrier and AWB, a tracking line, an instalment's label, a due date).
 */
const journeyEventSchema = z.object({
  code: z.enum(SOURCING_JOURNEY_EVENT_CODES),
  at: z.string().datetime().nullable(),
  done: z.boolean(),
  vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  reference: z.string().nullable(),
  amount: z.number().int().nullable(),
  currency: z.string().nullable(),
  detail: z.string().nullable(),
  location: z.string().nullable(),
});

/**
 * A component-sourcing project's timeline, derived on read from the records each stage belongs
 * to — see SOURCING_TIMELINE_STAGES.
 *
 * `stages` is the project rail, and from PO_PI onward it reports the FURTHEST any seller has got.
 * `vendors` is everyone the RFQ went to (the platform included) plus any seller bought from, each
 * with its own journey — the same one that vendor sees on its own portal.
 * COMPLETED is the exception — it waits for every track, because a project with one vendor's
 * goods still on the road is not complete.
 */
export const sourcingTimelineSchema = z
  .object({
    projectId: z.string().uuid(),
    currentStage: z.enum(SOURCING_TIMELINE_STAGES),
    stages: z.array(timelineStopSchema(z.enum(SOURCING_TIMELINE_STAGES))),
    vendors: z.array(
      z.object({
        vendorOrg: z.object({ id: z.string().uuid(), name: z.string() }),
        /** The platform vendor rather than one of the customer's own. */
        isPlatform: z.boolean(),
        /** Where its quote stands on the RFQ; null for a seller that was never a recipient. */
        rfqStatus: z.enum(RFQ_RECIPIENT_STATUSES).nullable(),
        /** When the RFQ reached it; null for a seller that was never a recipient. */
        sharedAt: z.string().datetime().nullable(),
        /** Where its agreement stands; null before a PO is raised. */
        poPiStatus: z.enum(PO_PI_STATUSES).nullable(),
        /** Null once its journey is complete. */
        currentStage: z.enum(SOURCING_SELLER_VIEW_STAGES).nullable(),
        /** RFQ received → quote → PO/PI → paid → shipped → received → quality cleared. */
        stages: z.array(timelineStopSchema(z.enum(SOURCING_SELLER_VIEW_STAGES))),
      }),
    ),
    /** The order tracker: five steps, each with the events inside it. */
    journey: z.array(
      z.object({
        step: z.enum(SOURCING_JOURNEY_STEPS),
        state: z.enum(['completed', 'current', 'pending']),
        at: z.string().datetime().nullable(),
        events: z.array(journeyEventSchema),
      }),
    ),
  })
  .openapi('SourcingTimeline');

/**
 * The vendor's own timeline on a project shared with it — see SOURCING_SELLER_VIEW_STAGES. Built
 * from the same records as the customer's, filtered to this one seller before anything leaves.
 */
export const vendorSourcingTimelineSchema = z
  .object({
    projectId: z.string().uuid(),
    /** Where this vendor's agreement stands; null before a PO is raised. */
    poPiStatus: z.enum(PO_PI_STATUSES).nullable(),
    /** Null once the journey is complete. */
    currentStage: z.enum(SOURCING_SELLER_VIEW_STAGES).nullable(),
    stages: z.array(timelineStopSchema(z.enum(SOURCING_SELLER_VIEW_STAGES))),
  })
  .openapi('VendorSourcingTimeline');
