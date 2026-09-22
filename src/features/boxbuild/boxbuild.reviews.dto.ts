import {
  DEFAULT_BOX_BUILD_SECTION_REVIEW_STATUS,
  type BoxBuildSectionReviewStatus,
} from '../../shared/constants/constants.js';
import type {
  BoxBuildEffectiveSectionRow,
  BoxBuildSectionRow,
  BoxBuildVendorSpecRow,
} from './boxbuild.repository.js';
import type {
  BoxBuildChangeRequestRow,
  BoxBuildSectionReviewRow,
} from './boxbuild.reviews.repository.js';
import type {
  BoxBuildChangeRequest,
  BoxBuildReviewSummary,
  BoxBuildSectionReview,
  BoxBuildSectionUnderReview,
  BoxBuildVendorSpecView,
} from './boxbuild.reviews.schema.js';

/**
 * Row -> response DTO mappers for the per-vendor requirement review. Pure, no I/O.
 *
 * The one thing worth knowing about this file: a MISSING review row is a real, valid state —
 * the vendor simply has not acted on that section yet — so `toBoxBuildSectionReview` accepts
 * `undefined` and reports `pending_review`. Keeping that default here rather than writing it
 * into the table on invite is what lets a vendor added late, or a board added late, work with
 * no backfill at all.
 */

export const toBoxBuildChangeRequest = (
  row: BoxBuildChangeRequestRow,
): BoxBuildChangeRequest => ({
  id: row.id,
  note: row.note,
  status: row.status as BoxBuildChangeRequest['status'],
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * `effectiveVersion` is the version of the spec the reader is looking at — the vendor's copy's, or
 * the original's — and is what the verdict's stamp is compared with. A review row whose stamp is
 * missing or different describes a spec that has since moved; a missing row is `pending_review`
 * and cannot be out of date.
 */
export const toBoxBuildSectionReview = (
  row: BoxBuildSectionReviewRow | undefined,
  changeRequests: BoxBuildChangeRequestRow[],
  effectiveVersion: number,
): BoxBuildSectionReview => {
  const requests = changeRequests.map(toBoxBuildChangeRequest);
  return {
    status:
      (row?.status as BoxBuildSectionReviewStatus | undefined) ??
      DEFAULT_BOX_BUILD_SECTION_REVIEW_STATUS,
    rejectionNote: row?.rejectionNote ?? null,
    reviewedAt: row?.reviewedAt?.toISOString() ?? null,
    reviewedVersion: row?.reviewedVersion ?? null,
    sectionChangedSinceReview:
      row !== undefined && (row.reviewedVersion ?? null) !== effectiveVersion,
    changeRequests: requests,
    openChangeRequests: requests.filter((request) => request.status === 'open').length,
  };
};

/**
 * Roll a set of per-section verdicts up into the review header ("7/13 approved").
 *
 * Takes the verdict list built from the SECTION list, not from the review rows: the
 * denominator is how many sections the customer actually saved, and counting rows would
 * quietly shrink it to the sections this vendor happens to have touched — a reviewer who has
 * approved two of thirteen would read as 2/2 done.
 */
export const toBoxBuildReviewSummary = (
  reviews: readonly BoxBuildSectionReview[],
): BoxBuildReviewSummary => ({
  sections: reviews.length,
  pendingReview: reviews.filter((r) => r.status === 'pending_review').length,
  underReview: reviews.filter((r) => r.status === 'under_review').length,
  approved: reviews.filter((r) => r.status === 'approved').length,
  rejected: reviews.filter((r) => r.status === 'rejected').length,
  changesRequested: reviews.filter((r) => r.status === 'changes_requested').length,
  openChangeRequests: reviews.reduce((sum, r) => sum + r.openChangeRequests, 0),
});

/** The customer's saved section plus one vendor's verdict on it, for the vendor's review
 *  screen. `updatedByMembershipId` is deliberately not carried across the org boundary. */
export const toBoxBuildSectionUnderReview = (
  section: BoxBuildEffectiveSectionRow,
  review: BoxBuildSectionReview,
): BoxBuildSectionUnderReview => ({
  id: section.id,
  projectId: section.projectId,
  section: section.section as BoxBuildSectionUnderReview['section'],
  boardIndex: section.boardIndex,
  handledBy: section.handledBy as BoxBuildSectionUnderReview['handledBy'],
  status: section.status as BoxBuildSectionUnderReview['status'],
  version: section.version,
  data: section.data,
  createdAt: section.createdAt.toISOString(),
  updatedAt: section.updatedAt.toISOString(),
  review,
  hasOwnCopy: section.hasOwnCopy,
  originalVersion: section.originalVersion,
  originalData: section.originalData,
});

/**
 * One vendor's spec of one section for the customer's per-vendor view. With no copy the vendor
 * reads the original, so `data` is null rather than a second copy of the payload for every vendor
 * — the original is in the response once, at the top level.
 */
export const toBoxBuildVendorSpecView = (
  original: BoxBuildSectionRow,
  copy: BoxBuildVendorSpecRow | undefined,
): BoxBuildVendorSpecView =>
  copy
    ? {
        hasOwnCopy: true,
        version: copy.version,
        updatedAt: copy.updatedAt.toISOString(),
        data: copy.data,
      }
    : { hasOwnCopy: false, version: original.version, updatedAt: null, data: null };
