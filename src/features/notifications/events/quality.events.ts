import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Quality events — incoming inspection (IQC tasks, AQL plans, checklists), non-conformances,
 * CAPAs and vendor return notes. All but the return note concern only the customer's own team;
 * a return note also goes to the vendor it is for. The services return the records, so the
 * payloads carry the numbers the rules print and the people recorded on them.
 */

const uuid = z.string().uuid();

/** The people on an IQC task — its participants. */
const taskPeopleSchema = z.object({
  inspectorMembershipId: uuid.nullable(),
  inspectedByMembershipId: uuid.nullable(),
  approvedByMembershipId: uuid.nullable(),
});

const taskPayloadSchema = z.object({
  taskId: uuid,
  taskNumber: z.string(),
  grnNumber: z.string().nullable(),
  people: taskPeopleSchema,
});

const ncrPayloadSchema = z.object({
  ncrId: uuid,
  ncrNumber: z.string(),
  vendorName: z.string().nullable(),
  disposition: z.string().nullable(),
});

const capaPayloadSchema = z.object({
  capaId: uuid,
  capaNumber: z.string(),
  title: z.string(),
  ncrNumber: z.string().nullable(),
});

export const qualityEvents = [
  defineEvent(
    'iqc.tasks_generated',
    z.object({
      grnId: uuid,
      grnNumber: z.string().nullable(),
      taskCount: z.number().int(),
    }),
  ),
  defineEvent('iqc.task_assigned', taskPayloadSchema),
  defineEvent('iqc.inspection_started', taskPayloadSchema),
  defineEvent('iqc.results_submitted', taskPayloadSchema),
  defineEvent(
    'iqc.reinspection_requested',
    taskPayloadSchema.extend({ directive: z.string() }),
  ),
  defineEvent('iqc.task_approved', taskPayloadSchema),
  defineEvent('iqc.task_rejected', taskPayloadSchema.extend({ reason: z.string() })),
  defineEvent('iqc.lot_putaway', taskPayloadSchema),
  defineEvent(
    'iqc.aql_plan_created',
    z.object({ planId: uuid, code: z.string(), name: z.string() }),
  ),
  defineEvent(
    'iqc.checklist_published',
    z.object({ checklistId: uuid, code: z.string(), name: z.string() }),
  ),
  // The checklist is gone by the time the event exists, so only its id is known.
  defineEvent('iqc.checklist_deleted', z.object({ checklistId: uuid })),
  defineEvent('ncr.raised', ncrPayloadSchema),
  defineEvent('ncr.disposition_set', ncrPayloadSchema),
  defineEvent('ncr.closed', ncrPayloadSchema),
  defineEvent('capa.raised', capaPayloadSchema),
  defineEvent('capa.closed', capaPayloadSchema),
  defineEvent(
    'return_note.created',
    z.object({
      noteId: uuid,
      noteNumber: z.string(),
      vendorOrgId: uuid.nullable(),
      vendorName: z.string().nullable(),
      projectId: uuid.nullable(),
    }),
  ),
] as const;
