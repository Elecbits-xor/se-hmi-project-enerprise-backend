import {
  BOX_BUILD_MEDIA_KINDS,
  BOX_BUILD_REWORK_STATUSES,
  BOX_BUILD_STATION_STATUSES,
  BOX_BUILD_VERDICTS,
} from '../../../shared/constants/constants.js';
import { z } from '../../../shared/zod.js';
import { defineEvent, orgRefSchema } from './envelope.js';

/**
 * Box build events — one per service action that announces something: the project created,
 * requirements submitted, a vendor's quotes and review verdicts, and production progress. Draft
 * saves announce nothing.
 *
 * Unlike PO/PI, the vendor-side services return no customer org or names, and the emitter may
 * not read. So these payloads carry ids plus what happened, and the processor loads the rest
 * (`BoxBuildContext`) once per event.
 */

/** Submission returns the whole project, so this one carries its names directly. */
const boxbuildProjectPayloadSchema = z.object({
  projectId: z.string().uuid(),
  projectName: z.string(),
  customerOrg: orgRefSchema,
});

const vendorActionSchema = z.object({
  projectId: z.string().uuid(),
  vendorOrgId: z.string().uuid(),
});

const boxbuildSectionPayloadSchema = vendorActionSchema.extend({
  sectionId: z.string().uuid(),
});

const sectionNotePayloadSchema = boxbuildSectionPayloadSchema.extend({
  note: z.string(),
});

/** The bulk verdicts — `sections` is how many the verdict now covers. */
const allSectionsPayloadSchema = vendorActionSchema.extend({
  sections: z.number().int(),
});

const boxbuildStagePayloadSchema = vendorActionSchema.extend({
  // A batch stage key — the service refuses any other before the event can be emitted.
  stage: z.string(),
  note: z.string().nullable(),
});

const stageStatusPayloadSchema = boxbuildStagePayloadSchema.extend({
  status: z.enum(BOX_BUILD_STATION_STATUSES),
});

/** Every rework edit emits, so the payload says which fields moved; `status` is null when the
 *  edit left it alone. Unit and station are null if the ticket was missing from the re-read. */
const boxbuildReworkPayloadSchema = vendorActionSchema.extend({
  ticketId: z.string().uuid(),
  serialNumber: z.string().nullable(),
  station: z.string().nullable(),
  status: z.enum(BOX_BUILD_REWORK_STATUSES).nullable(),
  changedFields: z.array(z.string()),
});

/** Creating returns the project, so its name is carried; nothing else is needed. */
const projectCreatedPayloadSchema = z.object({
  projectId: z.string().uuid(),
  projectName: z.string(),
});

/** The customer's accept names only the selection; the processor loads whose it is. */
const quoteAcceptedPayloadSchema = z.object({
  projectId: z.string().uuid(),
  selectionId: z.string().uuid(),
});

const changeRequestPayloadSchema = boxbuildSectionPayloadSchema.extend({
  requestId: z.string().uuid(),
});

const runRecordedPayloadSchema = vendorActionSchema.extend({
  unitId: z.string().uuid(),
  stage: z.string(),
  verdict: z.enum(BOX_BUILD_VERDICTS),
});

const mediaAttachedPayloadSchema = vendorActionSchema.extend({
  documentId: z.string().uuid(),
  stage: z.string(),
  kind: z.enum(BOX_BUILD_MEDIA_KINDS),
});

export const boxbuildEvents = [
  defineEvent('boxbuild.project_created', projectCreatedPayloadSchema),
  defineEvent('boxbuild.requirements_submitted', boxbuildProjectPayloadSchema),
  defineEvent('boxbuild.quote_drafted', vendorActionSchema),
  defineEvent('boxbuild.quote_submitted', vendorActionSchema),
  defineEvent('boxbuild.quote_withdrawn', vendorActionSchema),
  defineEvent('boxbuild.quote_accepted', quoteAcceptedPayloadSchema),
  defineEvent('boxbuild.section_reset', boxbuildSectionPayloadSchema),
  defineEvent('boxbuild.change_request_withdrawn', changeRequestPayloadSchema),
  defineEvent('boxbuild.run_recorded', runRecordedPayloadSchema),
  defineEvent('boxbuild.media_attached', mediaAttachedPayloadSchema),
  defineEvent('boxbuild.section_approved', boxbuildSectionPayloadSchema),
  defineEvent('boxbuild.all_sections_approved', allSectionsPayloadSchema),
  defineEvent('boxbuild.section_rejected', sectionNotePayloadSchema),
  defineEvent('boxbuild.section_changes_requested', sectionNotePayloadSchema),
  defineEvent('boxbuild.all_sections_sent_back', allSectionsPayloadSchema),
  defineEvent('boxbuild.stage_started', boxbuildStagePayloadSchema),
  defineEvent('boxbuild.stage_completed', boxbuildStagePayloadSchema),
  defineEvent('boxbuild.stage_status_set', stageStatusPayloadSchema),
  defineEvent('boxbuild.rework_updated', boxbuildReworkPayloadSchema),
] as const;
