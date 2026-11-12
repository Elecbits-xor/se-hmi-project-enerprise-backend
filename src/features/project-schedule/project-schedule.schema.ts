import { z } from '../../shared/zod.js';

/**
 * Request + response schemas for the project schedule (docs/47).
 *
 * A schedule is a vendor's list of stages on a project, each a free-text name with a start and an
 * end date. Nothing here is specific to a project type.
 */

const stageName = z.string().trim().min(1).max(200);

/** The vendor's own members on a stage. Checked by the service against the vendor org; repeats are
 *  ignored. */
const assigneeIds = z.array(z.string().uuid()).max(50);

/** Body of `POST .../schedule/items`. */
export const createScheduleItemSchema = z
  .object({
    name: stageName,
    startDate: z.string().date(),
    endDate: z.string().date(),
    /** Optional; omit or send `[]` for a stage nobody is on yet. */
    assigneeMembershipIds: assigneeIds.optional(),
  })
  .strict()
  // ISO dates compare correctly as strings. The CHECK constraint backs this up; refusing here
  // names the mistake instead of surfacing a constraint violation.
  .refine((v) => v.endDate >= v.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  })
  .openapi('CreateScheduleItem');

export type CreateScheduleItemInput = z.infer<typeof createScheduleItemSchema>;

/**
 * Body of `PATCH .../schedule/items/:itemId`. Any subset of the fields. `assigneeMembershipIds`
 * REPLACES the stage's assignees with exactly that list; `[]` clears them.
 *
 * The date order is checked by the service, not here: a PATCH may move one date only, and whether
 * it lands after the other depends on the stored row.
 */
export const updateScheduleItemSchema = z
  .object({
    name: stageName.optional(),
    startDate: z.string().date().optional(),
    endDate: z.string().date().optional(),
    assigneeMembershipIds: assigneeIds.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' })
  .openapi('UpdateScheduleItem');

export type UpdateScheduleItemInput = z.infer<typeof updateScheduleItemSchema>;

/**
 * Where a stage stands today. **Derived on every read, never stored**: before its start date it is
 * upcoming, between the two in progress, after its end date ended.
 */
export const scheduleItemStatusSchema = z
  .enum(['upcoming', 'in_progress', 'ended'])
  .openapi('ScheduleItemStatus');

export type ScheduleItemStatus = z.infer<typeof scheduleItemStatusSchema>;

export const scheduleItemSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    assignees: z.array(
      z.object({ membershipId: z.string().uuid(), name: z.string().nullable() }),
    ),
    startDate: z.string().date(),
    endDate: z.string().date(),
    status: scheduleItemStatusSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('ScheduleItem');

export type ScheduleItemDto = z.infer<typeof scheduleItemSchema>;

/** A stage as it stood in a saved version: the same as a live stage, without its timestamps. */
export const scheduleVersionItemSchema = scheduleItemSchema
  .omit({ createdAt: true, updatedAt: true })
  .openapi('ScheduleVersionItem');

/**
 * One saved state of a schedule: every stage right after a change. The status of each stage is
 * worked out against today, like a live stage's, so an old version reads as it would now.
 * `startDate` / `endDate` span its stages, and are null for a version left with none.
 */
export const scheduleVersionSchema = z
  .object({
    version: z.number().int().positive(),
    createdAt: z.string(),
    startDate: z.string().date().nullable(),
    endDate: z.string().date().nullable(),
    items: z.array(scheduleVersionItemSchema),
  })
  .openapi('ScheduleVersion');

export type ScheduleVersionDto = z.infer<typeof scheduleVersionSchema>;

/**
 * One vendor's schedule on the project. `startDate` and `endDate` are the earliest start and the
 * latest end across its items, computed rather than stored.
 */
export const vendorScheduleSchema = z
  .object({
    vendor: z.object({ orgId: z.string().uuid(), name: z.string() }),
    /** The schedule's latest saved version. Every add, edit and delete saves one. */
    version: z.number().int().positive(),
    startDate: z.string().date(),
    endDate: z.string().date(),
    items: z.array(scheduleItemSchema),
    /** The saved versions kept, **newest first**: at most `PROJECT_SCHEDULE_MAX_VERSIONS`. The
     *  first one is the same state as `items`. */
    versions: z.array(scheduleVersionSchema),
  })
  .openapi('VendorSchedule');

export type VendorScheduleDto = z.infer<typeof vendorScheduleSchema>;

/**
 * `GET .../schedule`. The customer gets one entry per vendor that has set a schedule; a vendor
 * gets at most one, its own. A vendor with no stages yet has no entry.
 */
export const projectScheduleSchema = z
  .object({ schedules: z.array(vendorScheduleSchema) })
  .openapi('ProjectSchedule');

export type ProjectScheduleDto = z.infer<typeof projectScheduleSchema>;

/** What each write answers with: the version it saved, plus the new stage's id on POST. */
export const scheduleItemCreatedSchema = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .openapi('ScheduleItemCreated');

export const scheduleVersionSavedSchema = z
  .object({ version: z.number().int().positive() })
  .openapi('ScheduleVersionSaved');
