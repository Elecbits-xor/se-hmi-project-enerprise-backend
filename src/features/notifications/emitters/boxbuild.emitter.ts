import type { BoxBuildProductionService } from '../../boxbuild/boxbuild.production.service.js';
import type { BoxBuildQuotesService } from '../../boxbuild/boxbuild.quotes.service.js';
import type { BoxBuildReviewsService } from '../../boxbuild/boxbuild.reviews.service.js';
import type { BoxBuildService } from '../../boxbuild/boxbuild.service.js';
import type { EventActor, EventMap } from '../notifications.types.js';

/**
 * Box build events: which service actions announce what, one map per service. Wired by wrapping
 * each service in its controller, so the services carry no notification code.
 *
 * The customer acts on `createProject`, `submitRequirements` and the quote accept; every other
 * action is the vendor's, through a context of `{ vendorOrgId, projectId, membershipId }`. Payloads carry only what the arguments
 * and result hold — the names the rules print are loaded by the processor.
 */

const vendorActor = (ctx: { vendorOrgId: string; membershipId: string }): EventActor => ({
  membershipId: ctx.membershipId,
  orgId: ctx.vendorOrgId,
  portalType: 'vendor',
});

const vendorAction = (ctx: { projectId: string; vendorOrgId: string }) => ({
  projectId: ctx.projectId,
  vendorOrgId: ctx.vendorOrgId,
});

export const boxbuildProjectEvents: EventMap<BoxBuildService> = {
  createProject: ([, ctx], project) => ({
    type: 'boxbuild.project_created',
    actor: { membershipId: ctx.membershipId, orgId: ctx.orgId, portalType: 'customer' },
    payload: { projectId: project.id, projectName: project.projectName },
  }),

  submitRequirements: ([orgId, , , membershipId], project) => ({
    type: 'boxbuild.requirements_submitted',
    actor: { membershipId, orgId, portalType: 'customer' },
    payload: {
      projectId: project.id,
      projectName: project.projectName,
      customerOrg: project.customer.org,
    },
  }),
};

export const boxbuildReviewEvents: EventMap<BoxBuildReviewsService> = {
  approveSection: ([ctx, sectionId]) => ({
    type: 'boxbuild.section_approved',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), sectionId },
  }),

  rejectSection: ([ctx, sectionId, note]) => ({
    type: 'boxbuild.section_rejected',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), sectionId, note },
  }),

  requestChanges: ([ctx, sectionId, note]) => ({
    type: 'boxbuild.section_changes_requested',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), sectionId, note },
  }),

  resetSection: ([ctx, sectionId]) => ({
    type: 'boxbuild.section_reset',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), sectionId },
  }),

  deleteChangeRequest: ([ctx, sectionId, requestId]) => ({
    type: 'boxbuild.change_request_withdrawn',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), sectionId, requestId },
  }),

  // One method behind both bulk buttons; the status it was given says which one was pressed.
  setStatusForEverySection: ([ctx, status], review) => ({
    type:
      status === 'approved'
        ? 'boxbuild.all_sections_approved'
        : 'boxbuild.all_sections_sent_back',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), sections: review.summary.sections },
  }),
};

export const boxbuildProductionEvents: EventMap<BoxBuildProductionService> = {
  recordRun: ([ctx, unitId, input]) => ({
    type: 'boxbuild.run_recorded',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), unitId, stage: input.stage, verdict: input.verdict },
  }),

  attachMedia: ([ctx, input]) => ({
    type: 'boxbuild.media_attached',
    actor: vendorActor(ctx),
    payload: {
      ...vendorAction(ctx),
      documentId: input.documentId,
      stage: input.stage,
      kind: input.kind,
    },
  }),

  startStage: ([ctx, stage, input]) => ({
    type: 'boxbuild.stage_started',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), stage, note: input.note ?? null },
  }),

  completeStage: ([ctx, stage, input]) => ({
    type: 'boxbuild.stage_completed',
    actor: vendorActor(ctx),
    payload: { ...vendorAction(ctx), stage, note: input.note ?? null },
  }),

  setStageStatus: ([ctx, stage, input]) => ({
    type: 'boxbuild.stage_status_set',
    actor: vendorActor(ctx),
    payload: {
      ...vendorAction(ctx),
      stage,
      status: input.status,
      note: input.note ?? null,
    },
  }),

  // Every edit emits; `changedFields` is what the vendor sent besides the status.
  updateRework: ([ctx, ticketId, input], production) => {
    const ticket = production.dashboard?.rework.find((t) => t.id === ticketId);
    return {
      type: 'boxbuild.rework_updated',
      actor: vendorActor(ctx),
      payload: {
        ...vendorAction(ctx),
        ticketId,
        serialNumber: ticket?.serialNumber ?? null,
        station: ticket?.station ?? null,
        status: input.status ?? null,
        changedFields: Object.keys(input).filter((field) => field !== 'status'),
      },
    };
  },
};

export const boxbuildQuoteEvents: EventMap<BoxBuildQuotesService> = {
  createOfferAsVendor: ([ctx]) => ({
    type: 'boxbuild.quote_drafted',
    actor: vendorActor(ctx),
    payload: vendorAction(ctx),
  }),

  // A null offer is the vendor withdrawing what it had forwarded.
  setForwardedOfferAsVendor: ([ctx, input]) => ({
    type: input.offerId ? 'boxbuild.quote_submitted' : 'boxbuild.quote_withdrawn',
    actor: vendorActor(ctx),
    payload: vendorAction(ctx),
  }),

  // Clearing the acceptance announces nothing; the payload names only the selection.
  setAcceptedQuoteForCustomer: ([ctx, input]) =>
    input.selectionId === null
      ? null
      : {
          type: 'boxbuild.quote_accepted',
          actor: {
            membershipId: ctx.membershipId,
            orgId: ctx.customerOrgId,
            portalType: 'customer',
          },
          payload: { projectId: ctx.projectId, selectionId: input.selectionId },
        },
};
