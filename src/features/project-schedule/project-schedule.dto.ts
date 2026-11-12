import type { ProjectScheduleVersion } from '../../db/schema/project-schedules.js';
import type {
  ScheduleAssigneeRow,
  ScheduleItemRow,
} from './project-schedule.repository.js';
import type {
  ScheduleItemDto,
  ScheduleItemStatus,
  ScheduleVersionDto,
  VendorScheduleDto,
} from './project-schedule.schema.js';

/**
 * Row → DTO. Pure: no awaits, no repo, no logger (CLAUDE.md §3).
 *
 * `today` is a parameter rather than read here, so one request computes every status against the
 * same date and the mappers stay pure.
 */

/** The derived status. ISO dates compare correctly as strings. */
export const scheduleItemStatus = (
  item: { startDate: string; endDate: string },
  today: string,
): ScheduleItemStatus => {
  if (today < item.startDate) return 'upcoming';
  if (today > item.endDate) return 'ended';
  return 'in_progress';
};

/** The people on each stage, keyed by stage id, in the order the rows came. */
const groupAssignees = (rows: ScheduleAssigneeRow[]) => {
  const byItem = new Map<string, ScheduleItemDto['assignees']>();
  for (const row of rows) {
    const list = byItem.get(row.itemId) ?? [];
    list.push({ membershipId: row.membershipId, name: row.name });
    byItem.set(row.itemId, list);
  }
  return byItem;
};

export const toScheduleItem = (
  row: ScheduleItemRow,
  assignees: ScheduleItemDto['assignees'],
  today: string,
): ScheduleItemDto => ({
  id: row.id,
  name: row.name,
  assignees,
  startDate: row.startDate,
  endDate: row.endDate,
  status: scheduleItemStatus(row, today),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * A schedule's saved versions as the API shows them, **newest first**. Assignees are stored by
 * id, so their names come from `names`; someone who has since left keeps their id, without one.
 */
export const toScheduleVersions = (
  versions: ProjectScheduleVersion[],
  names: Map<string, string | null>,
  today: string,
): ScheduleVersionDto[] =>
  [...versions].reverse().map((entry) => {
    const starts = entry.items.map((item) => item.startDate).sort();
    const ends = entry.items.map((item) => item.endDate).sort();
    return {
      version: entry.version,
      createdAt: entry.createdAt,
      startDate: starts[0] ?? null,
      endDate: ends[ends.length - 1] ?? null,
      items: entry.items.map((item) => ({
        id: item.id,
        name: item.name,
        assignees: item.assigneeMembershipIds.map((membershipId) => ({
          membershipId,
          name: names.get(membershipId) ?? null,
        })),
        startDate: item.startDate,
        endDate: item.endDate,
        status: scheduleItemStatus(item, today),
      })),
    };
  });

/**
 * Groups stages into one schedule per vendor, keeping the rows' order inside each. Vendors come
 * out in the order their first stage appears, so the vendor whose work starts first is listed
 * first.
 */
export const toVendorSchedules = (
  rows: ScheduleItemRow[],
  assigneeRows: ScheduleAssigneeRow[],
  versionsByVendor: Map<string, ScheduleVersionDto[]>,
  today: string,
): VendorScheduleDto[] => {
  const assignees = groupAssignees(assigneeRows);
  const byVendor = new Map<string, VendorScheduleDto>();
  for (const row of rows) {
    let schedule = byVendor.get(row.vendorOrgId);
    if (!schedule) {
      schedule = {
        vendor: { orgId: row.vendorOrgId, name: row.vendorName },
        version: row.version,
        startDate: row.startDate,
        endDate: row.endDate,
        items: [],
        versions: versionsByVendor.get(row.vendorOrgId) ?? [],
      };
      byVendor.set(row.vendorOrgId, schedule);
    }
    schedule.items.push(toScheduleItem(row, assignees.get(row.id) ?? [], today));
    if (row.startDate < schedule.startDate) schedule.startDate = row.startDate;
    if (row.endDate > schedule.endDate) schedule.endDate = row.endDate;
  }
  return [...byVendor.values()];
};
