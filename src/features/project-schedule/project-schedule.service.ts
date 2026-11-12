import createError from 'http-errors';
import type { RfqService } from '../rfq/rfq.service.js';
import { toScheduleVersions, toVendorSchedules } from './project-schedule.dto.js';
import type { ProjectScheduleRepository } from './project-schedule.repository.js';
import type {
  CreateScheduleItemInput,
  ProjectScheduleDto,
  UpdateScheduleItemInput,
} from './project-schedule.schema.js';

/**
 * The project schedule: each vendor's own list of stages on a project, with start and end dates
 * (docs/47).
 *
 * Every rule here is about ACCESS. What the stages are called, how many there are and how they
 * overlap is the vendor's business; the project type plays no part.
 *
 * Who may do what:
 *  - The customer reads every vendor's schedule on its own project, and writes none.
 *  - A vendor reads and writes only its own, and only on a project shared with it through the
 *    RFQ. Reading needs the share alone; writing also needs the customer relationship to still be
 *    active, the same split chat uses (`resolveSharedVendorRead` vs `resolveInvitedVendor`).
 *
 * Versions: every add, edit and delete appends the schedule's resulting stages to
 * `project_schedules.versions`. The repository does it in the same transaction as the change and
 * under the schedule's row lock, so the history has no gaps and no two changes share a number.
 */

/**
 * Today's date for the derived status. India time, the zone the platform's other date-based jobs
 * run in, so a stage does not turn "ended" at 05:30 local because UTC rolled over first.
 */
const STATUS_TIME_ZONE = 'Asia/Kolkata';
const today = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: STATUS_TIME_ZONE }).format(new Date());

type VendorCtx = { vendorOrgId: string; membershipId: string };

export const createProjectScheduleService = (deps: {
  repo: ProjectScheduleRepository;
  rfq: Pick<RfqService, 'resolveInvitedVendor' | 'resolveSharedVendorRead'>;
}) => {
  const { repo, rfq } = deps;

  const notFound = () =>
    createError(404, 'Schedule item not found', { code: 'SCHEDULE_ITEM_NOT_FOUND' });

  /**
   * The assignees, without repeats, once each is confirmed as one of the vendor's own members: a
   * stage is the vendor's work. `undefined` stays `undefined`, so a PATCH that leaves assignees out
   * leaves them alone.
   */
  const checkAssignees = async (
    membershipIds: string[] | undefined,
    vendorOrgId: string,
  ): Promise<string[] | undefined> => {
    if (membershipIds === undefined) return undefined;
    const unique = [...new Set(membershipIds)];
    if ((await repo.countOrgMembers(unique, vendorOrgId)) !== unique.length) {
      throw createError(400, 'Every assignee must be a member of your organization', {
        code: 'SCHEDULE_ASSIGNEE_INVALID',
      });
    }
    return unique;
  };

  /** Stages, the people on them and the saved versions, as the API shows them. */
  const readSchedules = async (filter: {
    projectId: string;
    orgId?: string;
    vendorOrgId?: string;
  }): Promise<ProjectScheduleDto> => {
    const [rows, stored] = await Promise.all([
      repo.listItems(filter),
      repo.listVersions(filter),
    ]);
    const memberIds = [
      ...new Set(
        stored.flatMap((schedule) =>
          schedule.versions.flatMap((entry) =>
            entry.items.flatMap((item) => item.assigneeMembershipIds),
          ),
        ),
      ),
    ];
    const [assignees, names] = await Promise.all([
      repo.listAssignees(rows.map((row) => row.id)),
      repo.listMemberNames(memberIds),
    ]);

    const now = today();
    const nameById = new Map(names.map((entry) => [entry.membershipId, entry.name]));
    const versionsByVendor = new Map(
      stored.map((schedule) => [
        schedule.vendorOrgId,
        toScheduleVersions(schedule.versions, nameById, now),
      ]),
    );
    return { schedules: toVendorSchedules(rows, assignees, versionsByVendor, now) };
  };

  /** The customer's view: every vendor's schedule on a project it owns. */
  const getAll = async (
    orgId: string,
    projectId: string,
  ): Promise<ProjectScheduleDto> => {
    if (!(await repo.ownsProject(orgId, projectId))) {
      throw createError(404, 'Project not found', { code: 'PROJECT_NOT_FOUND' });
    }
    return readSchedules({ projectId, orgId });
  };

  /** The vendor's view: its own schedule only. Still readable after the relationship ends. */
  const getOwn = async (
    vendorOrgId: string,
    projectId: string,
  ): Promise<ProjectScheduleDto> => {
    await rfq.resolveSharedVendorRead(projectId, vendorOrgId);
    return readSchedules({ projectId, vendorOrgId });
  };

  const addItem = async (
    ctx: VendorCtx,
    projectId: string,
    input: CreateScheduleItemInput,
  ): Promise<{ id: string; version: number }> => {
    // The customer org comes from the RFQ share, never from the request.
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    const assignees =
      (await checkAssignees(input.assigneeMembershipIds, ctx.vendorOrgId)) ?? [];

    return repo.addItem({
      projectId,
      orgId: customerOrgId,
      vendorOrgId: ctx.vendorOrgId,
      name: input.name,
      startDate: input.startDate,
      endDate: input.endDate,
      assigneeMembershipIds: assignees,
      createdByMembershipId: ctx.membershipId,
    });
  };

  const updateItem = async (
    ctx: VendorCtx,
    projectId: string,
    itemId: string,
    input: UpdateScheduleItemInput,
  ): Promise<{ version: number }> => {
    await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    const { assigneeMembershipIds, ...fields } = input;
    const assignees = await checkAssignees(assigneeMembershipIds, ctx.vendorOrgId);

    const outcome = await repo.updateItem({
      projectId,
      vendorOrgId: ctx.vendorOrgId,
      itemId,
      fields,
      assigneeMembershipIds: assignees,
      membershipId: ctx.membershipId,
    });
    if ('reason' in outcome) {
      if (outcome.reason === 'invalid_dates') {
        throw createError(400, 'The end date must be on or after the start date', {
          code: 'SCHEDULE_DATES_INVALID',
        });
      }
      throw notFound();
    }
    return outcome;
  };

  const removeItem = async (
    ctx: VendorCtx,
    projectId: string,
    itemId: string,
  ): Promise<{ version: number }> => {
    await rfq.resolveInvitedVendor(projectId, ctx.vendorOrgId);
    const outcome = await repo.removeItem({
      projectId,
      vendorOrgId: ctx.vendorOrgId,
      itemId,
      membershipId: ctx.membershipId,
    });
    if ('reason' in outcome) throw notFound();
    return outcome;
  };

  return { getAll, getOwn, addItem, updateItem, removeItem };
};

export type ProjectScheduleService = ReturnType<typeof createProjectScheduleService>;
