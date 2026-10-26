import type { BoxBuildProductionService } from '../../boxbuild/boxbuild.production.service.js';
import type { BoxBuildReviewsService } from '../../boxbuild/boxbuild.reviews.service.js';
import type { BoxBuildService } from '../../boxbuild/boxbuild.service.js';
import type { EventActor, EventMap } from '../notifications.types.js';

/**
 * Box build events: which service actions announce what, one map per service. Wired by wrapping
 * each service in its controller, so the services carry no notification code.
 *
 * The customer acts on `submitRequirements`; every other action is the vendor's, through a
 * context of `{ vendorOrgId, projectId, membershipId }`. Payloads carry only what the arguments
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
