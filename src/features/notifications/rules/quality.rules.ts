import type {
  EventOf,
  NotificationTarget,
  Participants,
  QualityEventType,
  RuleEntry,
} from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { plainRule } from './define.js';

/**
 * Who hears about quality work, and what they're told: the customer's own team. An IQC task's
 * participants are the people recorded on it (inspector, who inspected, who approved); an
 * assignment reaches the assignee as its subject. A vendor return note also goes to the vendor
 * it is for. No rule reads the database: the payloads carry what is printed.
 */

type TaskPeople = {
  inspectorMembershipId: string | null;
  inspectedByMembershipId: string | null;
  approvedByMembershipId: string | null;
};

const taskParticipants = (people: TaskPeople): Participants => ({
  myOrg: [
    people.inspectorMembershipId,
    people.inspectedByMembershipId,
    people.approvedByMembershipId,
  ].filter((id): id is string => id !== null),
});

const taskTarget = (taskId: string): NotificationTarget => ({
  kind: 'iqc_task',
  id: taskId,
});
const ncrTarget = (ncrId: string): NotificationTarget => ({ kind: 'ncr', id: ncrId });
const capaTarget = (capaId: string): NotificationTarget => ({ kind: 'capa', id: capaId });
const onGrn = (grnNumber: string | null) => (grnNumber ? ` (GRN ${grnNumber})` : '');
const fromVendor = (vendorName: string | null) =>
  vendorName ? ` for ${vendorName}` : '';

export const qualityRules: { [T in QualityEventType]: RuleEntry<EventOf<T>> } = {
  'iqc.tasks_generated': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `${p.taskCount} inspection task${p.taskCount === 1 ? '' : 's'} created${onGrn(p.grnNumber)}`,
      body: 'Assign them to inspectors to start incoming inspection.',
      target: { kind: 'grn', id: p.grnId },
      email: null,
    }),
  }),

  // The assignee is the subject: the one person this assignment is about.
  'iqc.task_assigned': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    subject: ({ payload }) => payload.people.inspectorMembershipId,
    render: ({ payload: p }) => ({
      title: `Inspection task ${p.taskNumber} assigned${onGrn(p.grnNumber)}`,
      body: 'Start the inspection when the lot is ready.',
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.inspection_started': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    render: ({ payload: p }) => ({
      title: `Inspection started on task ${p.taskNumber}${onGrn(p.grnNumber)}`,
      body: 'Results will follow once the inspector submits them.',
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.results_submitted': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    render: ({ payload: p }) => ({
      title: `Inspection results submitted for task ${p.taskNumber}${onGrn(p.grnNumber)}`,
      body: 'Review them and approve or reject the lot.',
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.reinspection_requested': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    render: ({ payload: p }) => ({
      title: `Re-inspection requested on task ${p.taskNumber}${onGrn(p.grnNumber)}`,
      body: `Directive: ${p.directive}`,
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.task_approved': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    render: ({ payload: p }) => ({
      title: `Inspection task ${p.taskNumber} approved${onGrn(p.grnNumber)}`,
      body: 'The lot can be put away.',
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.task_rejected': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    render: ({ payload: p }) => ({
      title: `Inspection task ${p.taskNumber} rejected${onGrn(p.grnNumber)}`,
      body: `Reason: ${p.reason}`,
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.lot_putaway': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload }) => taskParticipants(payload.people),
    render: ({ payload: p }) => ({
      title: `Lot from task ${p.taskNumber} put away${onGrn(p.grnNumber)}`,
      body: 'The inspected stock is now in storage.',
      target: taskTarget(p.taskId),
      email: null,
    }),
  }),

  'iqc.aql_plan_created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `AQL plan ${p.code} created: ${p.name}`,
      body: 'It can now be used on inspection checklists.',
      target: { kind: 'aql_plan', id: p.planId },
      email: null,
    }),
  }),

  'iqc.checklist_published': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Inspection checklist ${p.code} published: ${p.name}`,
      body: 'New inspection tasks will use this version.',
      target: { kind: 'iqc_checklist', id: p.checklistId },
      email: null,
    }),
  }),

  // Nothing to link to: the checklist is gone.
  'iqc.checklist_deleted': plainRule({
    notificationType: 'warning',
    hasHyperlink: false,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: 'An inspection checklist was deleted',
      body: 'Tasks that used it keep their recorded results.',
      target: { kind: 'iqc_checklist', id: p.checklistId },
      email: null,
    }),
  }),

  'ncr.raised': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `NCR ${p.ncrNumber} raised${fromVendor(p.vendorName)}`,
      body: 'Decide its disposition.',
      target: ncrTarget(p.ncrId),
      email: null,
    }),
  }),

  'ncr.disposition_set': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Disposition set on NCR ${p.ncrNumber}${p.disposition ? `: ${p.disposition}` : ''}`,
      body: 'Carry it out and close the NCR.',
      target: ncrTarget(p.ncrId),
      email: null,
    }),
  }),

  'ncr.closed': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `NCR ${p.ncrNumber} closed${fromVendor(p.vendorName)}`,
      body: 'No further action is open on it.',
      target: ncrTarget(p.ncrId),
      email: null,
    }),
  }),

  'capa.raised': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `CAPA ${p.capaNumber} raised: ${p.title}`,
      body: p.ncrNumber ? `For NCR ${p.ncrNumber}.` : 'Track its corrective actions.',
      target: capaTarget(p.capaId),
      email: null,
    }),
  }),

  'capa.closed': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `CAPA ${p.capaNumber} closed: ${p.title}`,
      body: 'Its corrective actions are complete.',
      target: capaTarget(p.capaId),
      email: null,
    }),
  }),

  // Goes to the vendor it is for and to the customer's own team; a note with no vendor org on
  // the platform reaches the team only.
  'return_note.created': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: ({ payload }) =>
      payload.vendorOrgId ? orgCounterparty(payload.vendorOrgId, 'vendor') : [],
    render: ({ payload: p }) => ({
      title: `Return note ${p.noteNumber} raised${fromVendor(p.vendorName)}`,
      body: 'Goods that failed inspection are being returned to the vendor.',
      target: {
        kind: 'vendor_return_note',
        id: p.noteId,
        projectId: p.projectId ?? undefined,
      },
      email: null,
    }),
  }),
};
