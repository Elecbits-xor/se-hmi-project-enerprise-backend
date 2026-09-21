import {
  BOX_BUILD_CHANGE_REQUEST_STATUSES,
  BOX_BUILD_SECTION_REVIEW_STATUSES,
  RFQ_RECIPIENT_STATUSES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { BOXBUILD_SECTIONS } from './boxbuild-sections/index.js';
import { boxbuildSectionSchema } from './boxbuild.schema.js';

/** The note a vendor attaches when asking for a change or rejecting a section. Required and
 *  bounded: an empty "please fix this" is the one thing a reviewer must not be able to send. */
export const sectionReviewNoteSchema = z.object({
  note: z.string().trim().min(1, 'A note is required').max(2000),
});

export type SectionReviewNoteInput = z.infer<typeof sectionReviewNoteSchema>;

/**
 * Edit one change request: reword it, settle it, or both. A PATCH with neither is refused
 * rather than treated as a no-op — it is always a client bug, and answering 200 to it hides
 * the bug behind a response that looks like success.
 */
export const updateChangeRequestSchema = z
  .object({
    note: z.string().trim().min(1).max(2000).optional(),
    status: z.enum(BOX_BUILD_CHANGE_REQUEST_STATUSES).optional(),
  })
  .refine((body) => body.note !== undefined || body.status !== undefined, {
    message: 'Provide at least one of `note` or `status`',
  });

export type UpdateChangeRequestInput = z.infer<typeof updateChangeRequestSchema>;

/** One change a vendor has asked for on one section. */
export const boxbuildChangeRequestSchema = z
  .object({
    id: z.string().uuid(),
    note: z.string(),
    status: z.enum(BOX_BUILD_CHANGE_REQUEST_STATUSES),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildChangeRequest');

export type BoxBuildChangeRequest = z.infer<typeof boxbuildChangeRequestSchema>;

/**
 * One vendor's verdict on one section.
 *
 * `status` is `pending_review` — and `reviewedAt` null — for a section the vendor has not
 * acted on yet. That state is DERIVED from the absence of a row rather than stored, so a
 * vendor invited today owes no backfill and a board added tomorrow needs no seeding.
 */
export const boxbuildSectionReviewSchema = z
  .object({
    status: z.enum(BOX_BUILD_SECTION_REVIEW_STATUSES),
    // Set only while `status` is `rejected`; any other verdict clears it, so a stale reason
    // can never sit under a section that has since been approved.
    rejectionNote: z.string().nullable(),
    reviewedAt: z.string().datetime().nullable(),
    // The version of the vendor's effective spec this verdict was given against; null while
    // `pending_review`. `sectionChangedSinceReview` is the answer the client actually wants: the
    // spec moved after the vendor spoke, so the verdict describes something that no longer exists.
    reviewedVersion: z.number().int().nullable(),
    sectionChangedSinceReview: z.boolean(),
    changeRequests: z.array(boxbuildChangeRequestSchema),
    // The count that gates approving: a section with an OPEN ask cannot be approved until
    // the vendor settles it, so the client can disable the button for the same reason the
    // service would refuse the call.
    openChangeRequests: z.number().int(),
  })
  .openapi('BoxBuildSectionReview');

export type BoxBuildSectionReview = z.infer<typeof boxbuildSectionReviewSchema>;

/** Where one vendor stands across the whole requirement set — the "7/13 approved" header. */
export const boxbuildReviewSummarySchema = z
  .object({
    sections: z.number().int(),
    pendingReview: z.number().int(),
    underReview: z.number().int(),
    approved: z.number().int(),
    rejected: z.number().int(),
    changesRequested: z.number().int(),
    openChangeRequests: z.number().int(),
  })
  .openapi('BoxBuildReviewSummary');

/**
 * One section as the REVIEWING VENDOR sees it: the customer's saved payload plus this
 * vendor's own verdict on it.
 *
 * The payload travels with the verdict rather than being fetched separately because the
 * review screen is one list — a reviewer reads the spec and acts on it in the same row, and
 * two endpoints would make that list two round-trips that can disagree with each other.
 *
 * `updatedByMembershipId` is dropped: it identifies a member of the CUSTOMER's org, which is
 * nothing a vendor needs in order to quote, and cross-org responses carry only what the
 * reader has a use for.
 */
export const boxbuildSectionUnderReviewSchema = boxbuildSectionSchema
  .omit({ updatedByMembershipId: true })
  .extend({
    review: boxbuildSectionReviewSchema,
    // `data` and `version` above are this vendor's EFFECTIVE spec. When the customer has answered
    // one of its change requests the vendor has its own copy, and these say so and give the
    // original alongside it so the screen can show what changed. `originalData` is null when
    // there is no copy, because `data` already is the original.
    hasOwnCopy: z.boolean(),
    originalVersion: z.number().int(),
    originalData: z.unknown().nullable(),
  })
  .openapi('BoxBuildSectionUnderReview');

export type BoxBuildSectionUnderReview = z.infer<typeof boxbuildSectionUnderReviewSchema>;

/** The vendor's whole review of one project. */
export const boxbuildVendorReviewSchema = z
  .object({
    projectId: z.string().uuid(),
    vendorOrgId: z.string().uuid(),
    summary: boxbuildReviewSummarySchema,
    sections: z.array(boxbuildSectionUnderReviewSchema),
  })
  .openapi('BoxBuildVendorReview');

export type BoxBuildVendorReview = z.infer<typeof boxbuildVendorReviewSchema>;

/** A section addressed the way a save addresses it — `boardIndex` null for a project-level
 *  section. Used wherever a review points back at the form. */
export const boxbuildSectionAddressSchema = z
  .object({
    section: z.enum(BOXBUILD_SECTIONS),
    boardIndex: z.number().int().nullable(),
  })
  .openapi('BoxBuildSectionAddress');

/**
 * One vendor's spec of one section, laid over the original the customer submitted.
 *
 * `data` is null when the vendor has no copy of its own — its spec is the original, which the
 * response carries once in `sections` rather than repeating it for every vendor. When the
 * customer has answered one of this vendor's change requests, `data` is that copy.
 */
export const boxbuildVendorSpecViewSchema = z
  .object({
    hasOwnCopy: z.boolean(),
    // The copy's version, or the original's when there is none — the number a verdict's
    // `reviewedVersion` is compared with.
    version: z.number().int(),
    updatedAt: z.string().datetime().nullable(),
    data: z.unknown().nullable(),
  })
  .openapi('BoxBuildVendorSpecView');

export type BoxBuildVendorSpecView = z.infer<typeof boxbuildVendorSpecViewSchema>;

/** One vendor's verdict on one section, as the CUSTOMER's per-vendor view lists it, with the spec
 *  that verdict is about. The original payload is not repeated per vendor — see `spec`. */
export const boxbuildCustomerSectionReviewSchema = boxbuildSectionAddressSchema
  .extend({
    sectionId: z.string().uuid(),
    spec: boxbuildVendorSpecViewSchema,
    review: boxbuildSectionReviewSchema,
  })
  .openapi('BoxBuildCustomerSectionReview');

export type BoxBuildCustomerSectionReview = z.infer<
  typeof boxbuildCustomerSectionReviewSchema
>;

export type BoxBuildReviewSummary = z.infer<typeof boxbuildReviewSummarySchema>;

/**
 * What ONE vendor is saying about this project's requirements. The customer's requirement
 * editor is per vendor because each vendor reviews the same set independently — Elecbits may
 * have approved `enclosure` while another vendor is still asking for changes on it — so
 * "which sections do I have to fix" only has an answer once a vendor is named.
 */
export const boxbuildVendorReviewLensSchema = z
  .object({
    vendorOrgId: z.string().uuid(),
    vendorName: z.string(),
    // Where this vendor stands on the RFQ itself (pending / submitted / accepted), so the
    // customer sees the review beside the quote it will turn into.
    recipientStatus: z.enum(RFQ_RECIPIENT_STATUSES),
    summary: boxbuildReviewSummarySchema,
    sections: z.array(boxbuildCustomerSectionReviewSchema),
    // The sections THIS vendor is asking the customer to change or has rejected — the ones the
    // customer answers with a copy for this vendor.
    reopenedSections: z.array(boxbuildSectionAddressSchema),
  })
  .openapi('BoxBuildVendorReviewLens');

/**
 * Every vendor's review of one project, for the customer.
 *
 * `reopenedSections` is the union across vendors of the sections any vendor is asking to change or
 * has rejected; each vendor's own list is on its lens, and that is the one that says which vendor's
 * copy the customer answers. Derived server-side so the rule has one home.
 */
export const boxbuildProjectReviewsSchema = z
  .object({
    projectId: z.string().uuid(),
    // The ORIGINAL spec, frozen at submission. Each vendor's `spec` is laid over it.
    sections: z.array(boxbuildSectionSchema),
    vendors: z.array(boxbuildVendorReviewLensSchema),
    reopenedSections: z.array(boxbuildSectionAddressSchema),
  })
  .openapi('BoxBuildProjectReviews');

export type BoxBuildProjectReviews = z.infer<typeof boxbuildProjectReviewsSchema>;
