import createError from 'http-errors';
import type { Logger } from 'pino';
import {
  isBoxBuildRequirementsSubmitted,
  MAX_BOX_BUILD_CHANGE_REQUESTS_PER_SECTION,
  type BoxBuildSectionReviewStatus,
} from '../../shared/constants/constants.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { toBoxBuildSection } from './boxbuild.dto.js';
import type {
  BoxBuildEffectiveSectionRow,
  BoxBuildProjectRow,
  BoxBuildRepository,
  BoxBuildSectionRow,
} from './boxbuild.repository.js';
import {
  toBoxBuildChangeRequest,
  toBoxBuildReviewSummary,
  toBoxBuildSectionReview,
  toBoxBuildSectionUnderReview,
  toBoxBuildVendorSpecView,
} from './boxbuild.reviews.dto.js';
import type {
  BoxBuildChangeRequestRow,
  BoxBuildReviewsRepository,
  BoxBuildSectionReviewRow,
} from './boxbuild.reviews.repository.js';
import type {
  BoxBuildChangeRequest,
  BoxBuildProjectReviews,
  BoxBuildSectionReview,
  BoxBuildVendorReview,
  UpdateChangeRequestInput,
} from './boxbuild.reviews.schema.js';

/** Who is reviewing, and what. Every vendor-side call carries exactly this. */
interface VendorReviewContext {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
}

/** Change requests bucketed by review, so one query serves a whole project's sections. */
const groupRequestsByReview = (
  rows: BoxBuildChangeRequestRow[],
): Map<string, BoxBuildChangeRequestRow[]> => {
  const byReview = new Map<string, BoxBuildChangeRequestRow[]>();
  for (const row of rows) {
    const bucket = byReview.get(row.reviewId);
    if (bucket) bucket.push(row);
    else byReview.set(row.reviewId, [row]);
  }
  return byReview;
};

/**
 * Per-vendor review of a box build requirement set. Functions + DI.
 *
 * The model, because it is the one thing worth understanding before reading any of it: a box
 * build RFQ goes to SEVERAL vendors at once (elecbits is seeded as one of them the moment
 * requirements are submitted), and every one of them reviews the SAME requirement set
 * independently. So a verdict is a row per (vendor, section) — never a column on the section —
 * and the section payload is never copied per vendor.
 *
 * That last part is the deliberate decision, refined once a spec can change after submission. The
 * original is frozen, and a vendor gets its OWN copy only when the customer answers that vendor's
 * change request. So "vendor A asked me to change this" cannot leave vendor B quoting a spec that
 * moved under it: B keeps reading the original, and its verdict keeps standing. Every verdict is
 * stamped with the version of the spec it was given against, so a verdict the spec has since
 * outrun is visible rather than silently stale.
 *
 * The vendor side addresses sections by `sectionId` rather than by `(section, boardIndex)`:
 * a reviewer works from the list it just fetched, so it has the ids, and the alternative would
 * double every write path to cover the project-scoped and per-board halves of the address.
 */
export const createBoxBuildReviewsService = (deps: {
  repo: BoxBuildRepository;
  reviews: BoxBuildReviewsRepository;
  rfq: RfqService;
  log: Logger;
}) => {
  const { repo, reviews, rfq, log } = deps;

  /**
   * The vendor gate, plus the project it opens onto.
   *
   * Two facts, both from the RFQ share: the project was shared with this vendor and the
   * relationship is still live (`resolveInvitedVendor` — 404 for the first, 403 for the
   * second). Then the box build row itself, looked up under the CUSTOMER's org: a project of
   * another kind, or one whose id came from somewhere else, is a 404 rather than a confusing
   * empty section list.
   */
  const resolveVendorProject = async (
    ctx: VendorReviewContext,
  ): Promise<{ customerOrgId: string; project: BoxBuildProjectRow }> => {
    const customerOrgId = await rfq.resolveInvitedVendor(ctx.projectId, ctx.vendorOrgId);
    const project = await repo.findById(customerOrgId, ctx.projectId);
    if (!project) throw createError(404, 'Project not found');
    return { customerOrgId, project };
  };

  /**
   * Requirements must have been SUBMITTED before a vendor may act on them.
   *
   * In practice the RFQ is opened by that very submit, so this only bites when a customer
   * shares a project manually first. Reviewing a draft would be reviewing a form still being
   * typed into: the customer would get change requests against text they were mid-sentence on,
   * and the vendor's verdicts would be against a spec that moved after they were written.
   * Reading stays allowed — a read-only preview of an unfinished form is harmless.
   */
  const assertReviewable = (project: BoxBuildProjectRow): void => {
    if (!isBoxBuildRequirementsSubmitted(project.phase)) {
      throw createError(
        409,
        'The customer has not submitted these requirements yet, so they cannot be reviewed',
        { code: 'BOXBUILD_REQUIREMENTS_NOT_SUBMITTED' },
      );
    }
  };

  /** The section this write is about, scoped to the project and its owner — so a section id
   *  from another customer's project resolves to nothing. */
  const resolveSection = async (
    customerOrgId: string,
    projectId: string,
    sectionId: string,
  ): Promise<BoxBuildSectionRow> => {
    const section = await repo.findSectionById(customerOrgId, projectId, sectionId);
    if (!section) throw createError(404, 'Section not found');
    return section;
  };

  /** Everything the write paths resolve before touching a review row, in one step. */
  const resolveWriteTarget = async (
    ctx: VendorReviewContext,
    sectionId: string,
  ): Promise<{ customerOrgId: string; section: BoxBuildSectionRow }> => {
    const { customerOrgId, project } = await resolveVendorProject(ctx);
    assertReviewable(project);
    return {
      customerOrgId,
      section: await resolveSection(customerOrgId, ctx.projectId, sectionId),
    };
  };

  /** This vendor's existing verdict on a section, or a 404 — used by the paths that edit
   *  something hanging off a review, which cannot exist before the review does. */
  const requireReview = async (
    vendorOrgId: string,
    sectionId: string,
  ): Promise<BoxBuildSectionReviewRow> => {
    const review = await reviews.findByVendorSection(vendorOrgId, sectionId);
    if (!review) {
      throw createError(404, 'No review of this section by your organization yet');
    }
    return review;
  };

  /** Attach this vendor's verdicts to a project's sections, filling `pending_review` in for
   *  the ones it has not acted on. Shared by both portals' read paths. */
  const attachReviews = async (
    sections: BoxBuildEffectiveSectionRow[],
    reviewRows: BoxBuildSectionReviewRow[],
  ): Promise<Map<string, BoxBuildSectionReview>> => {
    const requests = groupRequestsByReview(
      await reviews.listChangeRequests(reviewRows.map((row) => row.id)),
    );
    const bySection = new Map(reviewRows.map((row) => [row.sectionId, row]));
    return new Map(
      sections.map((section) => {
        const review = bySection.get(section.id);
        return [
          section.id,
          toBoxBuildSectionReview(
            review,
            review ? (requests.get(review.id) ?? []) : [],
            section.version,
          ),
        ];
      }),
    );
  };

  /**
   * The vendor's review screen: every saved section with its payload, plus this vendor's own
   * verdict and change requests on each.
   *
   * One call rather than "sections" + "my verdicts", because the screen is a single list — the
   * reviewer reads the spec and acts on it in the same row, and two round-trips could show a
   * verdict against a payload that has since been re-saved.
   */
  const getVendorReview = async (
    ctx: VendorReviewContext,
  ): Promise<BoxBuildVendorReview> => {
    const { customerOrgId } = await resolveVendorProject(ctx);
    const [sections, reviewRows] = await Promise.all([
      // This vendor's own view of the spec: its copy where the customer has answered one of its
      // change requests, the original everywhere else.
      repo.listEffectiveSections(customerOrgId, ctx.projectId, ctx.vendorOrgId),
      reviews.listByVendor(ctx.projectId, ctx.vendorOrgId),
    ]);

    const bySection = await attachReviews(sections, reviewRows);
    const items = sections.map((section) =>
      toBoxBuildSectionUnderReview(
        section,
        bySection.get(section.id) as BoxBuildSectionReview,
      ),
    );

    return {
      projectId: ctx.projectId,
      vendorOrgId: ctx.vendorOrgId,
      summary: toBoxBuildReviewSummary(items.map((item) => item.review)),
      sections: items,
    };
  };

  /** Shared body of approve / reject / reset: resolve, write the status, log it. */
  const setSectionStatus = async (
    ctx: VendorReviewContext,
    sectionId: string,
    status: BoxBuildSectionReviewStatus,
    rejectionNote: string | null,
  ): Promise<BoxBuildSectionReview> => {
    const { customerOrgId, section } = await resolveWriteTarget(ctx, sectionId);

    const review = await reviews.upsertReview({
      sectionId: section.id,
      projectId: ctx.projectId,
      orgId: customerOrgId,
      vendorOrgId: ctx.vendorOrgId,
      status,
      rejectionNote,
      membershipId: ctx.membershipId,
    });

    log.info(
      {
        vendorOrgId: ctx.vendorOrgId,
        customerOrgId,
        projectId: ctx.projectId,
        section: section.section,
        boardIndex: section.boardIndex,
        status,
        reviewedVersion: review.reviewedVersion,
      },
      'boxbuild section review status set',
    );

    const requests = await reviews.listChangeRequests([review.id]);
    // Just stamped with the effective version, so it is current by construction.
    return toBoxBuildSectionReview(
      review,
      requests,
      review.reviewedVersion ?? section.version,
    );
  };

  /**
   * Approve one section — refused while the vendor still has an OPEN change request on it.
   *
   * The guard is the vendor's own consistency, not the customer's: approving a section you are
   * simultaneously asking to be changed leaves the customer with an ask they cannot act on and
   * a spec they cannot edit (an approved section is not reopened). Settling the request —
   * approve or reject it — is the way through, so the message names that.
   */
  const approveSection = async (
    ctx: VendorReviewContext,
    sectionId: string,
  ): Promise<BoxBuildSectionReview> => {
    const review = await reviews.findByVendorSection(ctx.vendorOrgId, sectionId);
    if (review) {
      const { open } = await reviews.countChangeRequests(review.id);
      if (open > 0) {
        throw createError(
          400,
          `Settle the ${open} open change request(s) on this section before approving it`,
          { code: 'BOXBUILD_REVIEW_OPEN_CHANGE_REQUESTS', details: { open } },
        );
      }
    }
    return setSectionStatus(ctx, sectionId, 'approved', null);
  };

  const rejectSection = (
    ctx: VendorReviewContext,
    sectionId: string,
    note: string,
  ): Promise<BoxBuildSectionReview> => setSectionStatus(ctx, sectionId, 'rejected', note);

  /** Undo a verdict: back to `under_review`, rejection reason cleared. The change requests are
   *  deliberately left standing — resetting the status is not the same as dropping the asks. */
  const resetSection = (
    ctx: VendorReviewContext,
    sectionId: string,
  ): Promise<BoxBuildSectionReview> =>
    setSectionStatus(ctx, sectionId, 'under_review', null);

  /**
   * Ask the customer for a change on one section: the verdict moves to `changes_requested` and
   * the ask is recorded, in one transaction (see the repository).
   *
   * This is the write that REOPENS the section for the customer, whose requirements are
   * otherwise frozen after submission — which is the whole point of the feature.
   */
  const requestChanges = async (
    ctx: VendorReviewContext,
    sectionId: string,
    note: string,
  ): Promise<BoxBuildSectionReview> => {
    const { customerOrgId, section } = await resolveWriteTarget(ctx, sectionId);

    const existing = await reviews.findByVendorSection(ctx.vendorOrgId, sectionId);
    if (existing) {
      const { total } = await reviews.countChangeRequests(existing.id);
      if (total >= MAX_BOX_BUILD_CHANGE_REQUESTS_PER_SECTION) {
        throw createError(
          409,
          `This section already carries ${total} change requests; settle or remove some before adding another`,
          { code: 'BOXBUILD_CHANGE_REQUEST_LIMIT' },
        );
      }
    }

    const { review } = await reviews.requestChanges({
      sectionId: section.id,
      projectId: ctx.projectId,
      orgId: customerOrgId,
      vendorOrgId: ctx.vendorOrgId,
      status: 'changes_requested',
      // Cleared: a section being sent back for changes is not a rejected one, and a reason
      // left over from an earlier rejection would read as part of this ask.
      rejectionNote: null,
      membershipId: ctx.membershipId,
      note,
    });

    log.info(
      {
        vendorOrgId: ctx.vendorOrgId,
        customerOrgId,
        projectId: ctx.projectId,
        section: section.section,
        boardIndex: section.boardIndex,
        reviewedVersion: review.reviewedVersion,
      },
      'boxbuild section changes requested',
    );

    return toBoxBuildSectionReview(
      review,
      await reviews.listChangeRequests([review.id]),
      review.reviewedVersion ?? section.version,
    );
  };

  /** Reword one of this vendor's asks, settle it (`approved` / `rejected`), or both. */
  const updateChangeRequest = async (
    ctx: VendorReviewContext,
    sectionId: string,
    requestId: string,
    patch: UpdateChangeRequestInput,
  ): Promise<BoxBuildChangeRequest> => {
    await resolveWriteTarget(ctx, sectionId);
    const review = await requireReview(ctx.vendorOrgId, sectionId);

    const row = await reviews.updateChangeRequest(
      review.id,
      requestId,
      patch,
      ctx.membershipId,
    );
    if (!row) throw createError(404, 'Change request not found');
    return toBoxBuildChangeRequest(row);
  };

  /** Withdraw one of this vendor's asks entirely. The section's status is left where it is —
   *  the vendor decides whether removing the last ask means the section is now approved. */
  const deleteChangeRequest = async (
    ctx: VendorReviewContext,
    sectionId: string,
    requestId: string,
  ): Promise<void> => {
    await resolveWriteTarget(ctx, sectionId);
    const review = await requireReview(ctx.vendorOrgId, sectionId);

    if (!(await reviews.deleteChangeRequest(review.id, requestId))) {
      throw createError(404, 'Change request not found');
    }
  };

  /**
   * Set the same verdict on every saved section at once — "Approve all" and "Send all back".
   *
   * `send-all-back` carries no note on purpose: it is the gesture for "this whole set needs
   * another pass", and inventing one note to attach to thirteen unrelated sections would put
   * the same sentence under all of them. Per-section asks are what `request-changes` is for.
   */
  const setStatusForEverySection = async (
    ctx: VendorReviewContext,
    status: Extract<BoxBuildSectionReviewStatus, 'approved' | 'changes_requested'>,
  ): Promise<BoxBuildVendorReview> => {
    const { customerOrgId, project } = await resolveVendorProject(ctx);
    assertReviewable(project);

    const affected = await reviews.setStatusForEverySection({
      projectId: ctx.projectId,
      orgId: customerOrgId,
      vendorOrgId: ctx.vendorOrgId,
      status,
      rejectionNote: null,
      membershipId: ctx.membershipId,
    });

    log.info(
      {
        vendorOrgId: ctx.vendorOrgId,
        customerOrgId,
        projectId: ctx.projectId,
        status,
        sections: affected,
      },
      'boxbuild bulk section review status set',
    );

    return getVendorReview(ctx);
  };

  /**
   * The CUSTOMER's view: what every vendor holding this RFQ says about the requirements.
   *
   * Per vendor, because that is the only level at which "which sections must I fix" has an
   * answer — elecbits may have approved `enclosure` while another vendor is still asking for
   * changes on it. `reopenedSections` is the cross-vendor roll-up the editor needs, derived
   * from the same rule the save path enforces so the form cannot unlock a field the save
   * would then refuse.
   */
  const getProjectReviews = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProjectReviews> => {
    // The project must be this customer's own box build project.
    const project = await repo.findById(orgId, projectId);
    if (!project) throw createError(404, 'Project not found');

    const [sections, reviewRows, recipients, copies] = await Promise.all([
      repo.listSections(orgId, projectId),
      reviews.listByProject(orgId, projectId),
      rfq.listRecipients(orgId, projectId),
      repo.listVendorCopiesByProject(orgId, projectId),
    ]);

    const requests = groupRequestsByReview(
      await reviews.listChangeRequests(reviewRows.map((row) => row.id)),
    );
    const copyByVendorSection = new Map(
      copies.map((copy) => [`${copy.vendorOrgId}:${copy.sectionId}`, copy]),
    );

    type SectionAddress = BoxBuildProjectReviews['reopenedSections'][number];
    const addressOf = (section: BoxBuildSectionRow): SectionAddress => ({
      section: section.section as SectionAddress['section'],
      boardIndex: section.boardIndex,
    });

    const vendors = recipients.recipients.map((recipient) => {
      const own = reviewRows.filter((row) => row.vendorOrgId === recipient.vendorOrg.id);
      const bySection = new Map(own.map((row) => [row.sectionId, row]));

      const items = sections.map((section) => {
        const review = bySection.get(section.id);
        // The spec THIS vendor reads: its own copy if the customer has answered a change request
        // for it, otherwise the original — and the verdict is judged against that same version.
        const spec = toBoxBuildVendorSpecView(
          section,
          copyByVendorSection.get(`${recipient.vendorOrg.id}:${section.id}`),
        );
        return {
          sectionId: section.id,
          ...addressOf(section),
          spec,
          review: toBoxBuildSectionReview(
            review,
            review ? (requests.get(review.id) ?? []) : [],
            spec.version,
          ),
        };
      });

      const asking = new Set(
        items
          .filter(
            (item) =>
              item.review.status === 'changes_requested' ||
              item.review.status === 'rejected',
          )
          .map((item) => item.sectionId),
      );

      return {
        vendorOrgId: recipient.vendorOrg.id,
        vendorName: recipient.vendorOrg.name,
        recipientStatus: recipient.status,
        summary: toBoxBuildReviewSummary(items.map((item) => item.review)),
        sections: items,
        reopenedSections: sections
          .filter((section) => asking.has(section.id))
          .map(addressOf),
      };
    });

    // Kept for one release: the union across vendors, which is what this field meant before each
    // vendor carried its own list.
    const reopened = new Set(
      reviewRows
        .filter((row) => row.status === 'changes_requested' || row.status === 'rejected')
        .map((row) => row.sectionId),
    );

    return {
      projectId,
      sections: sections.map(toBoxBuildSection),
      vendors,
      reopenedSections: sections
        .filter((section) => reopened.has(section.id))
        .map(addressOf),
    };
  };

  return {
    getVendorReview,
    approveSection,
    rejectSection,
    resetSection,
    requestChanges,
    updateChangeRequest,
    deleteChangeRequest,
    setStatusForEverySection,
    getProjectReviews,
  };
};

export type BoxBuildReviewsService = ReturnType<typeof createBoxBuildReviewsService>;
