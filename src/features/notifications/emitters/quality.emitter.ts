import type { CapaService } from '../../capa/capa.service.js';
import type { IqcService } from '../../iqc/iqc.service.js';
import type { VendorReturnNoteService } from '../../ncr/ncr.return-note.service.js';
import type { NcrService } from '../../ncr/ncr.service.js';
import type { EventActor, EventMap } from '../notifications.types.js';

/**
 * Quality events: which IQC, NCR, CAPA and return-note actions announce what. Quality is the
 * customer's, so every actor is on the customer face. Where a method takes no member (an optional
 * or missing `membershipId`), the call announces nothing — an event must name who acted.
 */

const customer = (orgId: string, membershipId: string): EventActor => ({
  membershipId,
  orgId,
  portalType: 'customer',
});

type Task = Awaited<ReturnType<IqcService['startTask']>>;

const taskPayload = (task: Task) => ({
  taskId: task.id,
  taskNumber: task.taskNumber,
  grnNumber: task.grnNumber ?? null,
  people: {
    inspectorMembershipId: task.assignedInspectorMembershipId ?? null,
    inspectedByMembershipId: task.inspectedByMembershipId ?? null,
    approvedByMembershipId: task.managerApprovedByMembershipId ?? null,
  },
});

type Ncr = Awaited<ReturnType<NcrService['closeNcr']>>;

const ncrPayload = (ncr: Ncr) => ({
  ncrId: ncr.id,
  ncrNumber: ncr.ncrNumber,
  vendorName: ncr.vendorName ?? null,
  disposition: ncr.disposition ?? null,
});

type Capa = Awaited<ReturnType<CapaService['closeCapa']>>;

const capaPayload = (capa: Capa) => ({
  capaId: capa.id,
  capaNumber: capa.capaNumber,
  title: capa.title,
  ncrNumber: capa.ncrNumber ?? null,
});

export const iqcEvents: EventMap<IqcService> = {
  generateTasksFromGrn: ([orgId, grnId, membershipId], list) =>
    list.total === 0
      ? null
      : membershipId
        ? {
            type: 'iqc.tasks_generated',
            actor: customer(orgId, membershipId),
            payload: {
              grnId,
              grnNumber: list.items[0]?.grnNumber ?? null,
              taskCount: list.total,
            },
          }
        : null,

  assignTask: ([orgId, , , membershipId], task) => ({
    type: 'iqc.task_assigned',
    actor: customer(orgId, membershipId),
    payload: taskPayload(task),
  }),

  startTask: ([orgId, , membershipId], task) => ({
    type: 'iqc.inspection_started',
    actor: customer(orgId, membershipId),
    payload: taskPayload(task),
  }),

  submitInspection: ([orgId, , , membershipId], task) => ({
    type: 'iqc.results_submitted',
    actor: customer(orgId, membershipId),
    payload: taskPayload(task),
  }),

  requestReinspection: ([orgId, , input, membershipId], task) => ({
    type: 'iqc.reinspection_requested',
    actor: customer(orgId, membershipId),
    payload: { ...taskPayload(task), directive: input.directive },
  }),

  approveTask: ([orgId, , , membershipId], task) => ({
    type: 'iqc.task_approved',
    actor: customer(orgId, membershipId),
    payload: taskPayload(task),
  }),

  rejectTask: ([orgId, , input, membershipId], task) => ({
    type: 'iqc.task_rejected',
    actor: customer(orgId, membershipId),
    payload: { ...taskPayload(task), reason: input.reason },
  }),

  putAwayTask: ([orgId, , , membershipId], task) => ({
    type: 'iqc.lot_putaway',
    actor: customer(orgId, membershipId),
    payload: taskPayload(task),
  }),

  createAqlPlan: ([orgId, , membershipId], plan) =>
    membershipId
      ? {
          type: 'iqc.aql_plan_created',
          actor: customer(orgId, membershipId),
          payload: { planId: plan.id, code: plan.code, name: plan.name },
        }
      : null,

  publishChecklist: ([orgId, , membershipId], checklist) =>
    membershipId
      ? {
          type: 'iqc.checklist_published',
          actor: customer(orgId, membershipId),
          payload: {
            checklistId: checklist.id,
            code: checklist.code,
            name: checklist.name,
          },
        }
      : null,

  deleteChecklist: ([orgId, checklistId, membershipId]) =>
    membershipId
      ? {
          type: 'iqc.checklist_deleted',
          actor: customer(orgId, membershipId),
          payload: { checklistId },
        }
      : null,
};

export const ncrEvents: EventMap<NcrService> = {
  createNcr: ([orgId, , , membershipId], ncr) =>
    membershipId
      ? {
          type: 'ncr.raised',
          actor: customer(orgId, membershipId),
          payload: ncrPayload(ncr),
        }
      : null,

  createNcrFromIqc: ([orgId, , , membershipId], ncr) =>
    membershipId
      ? {
          type: 'ncr.raised',
          actor: customer(orgId, membershipId),
          payload: ncrPayload(ncr),
        }
      : null,

  approveDisposition: ([orgId, , , , membershipId], ncr) =>
    membershipId
      ? {
          type: 'ncr.disposition_set',
          actor: customer(orgId, membershipId),
          payload: ncrPayload(ncr),
        }
      : null,

  closeNcr: ([orgId, , , membershipId], ncr) => ({
    type: 'ncr.closed',
    actor: customer(orgId, membershipId),
    payload: ncrPayload(ncr),
  }),
};

export const capaEvents: EventMap<CapaService> = {
  createCapa: ([orgId, , membershipId], capa) =>
    membershipId
      ? {
          type: 'capa.raised',
          actor: customer(orgId, membershipId),
          payload: capaPayload(capa),
        }
      : null,

  closeCapa: ([orgId, , , membershipId], capa) =>
    membershipId
      ? {
          type: 'capa.closed',
          actor: customer(orgId, membershipId),
          payload: capaPayload(capa),
        }
      : null,
};

export const returnNoteEvents: EventMap<VendorReturnNoteService> = {
  createNote: ([orgId, , actor], note) => ({
    type: 'return_note.created',
    actor: customer(orgId, actor.membershipId),
    payload: {
      noteId: note.id,
      noteNumber: note.noteNumber,
      vendorOrgId: note.vendorOrgId ?? null,
      vendorName: note.vendorName ?? null,
      projectId: note.projectId ?? null,
    },
  }),
};
