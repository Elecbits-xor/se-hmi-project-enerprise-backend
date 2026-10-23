import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  iqcAqlPlans,
  iqcAuditLogs,
  iqcChecklists,
  iqcNumberSequences,
  iqcSettings,
  iqcTasks,
  type IqcAqlPlanRow,
  type IqcAuditLogRow,
  type IqcChecklistRow,
  type IqcSettingsRow,
  type IqcTaskRow,
} from '../../db/schema/iqc.js';
import { memberships, users } from '../../db/schema/identity.js';
import { grns, grnLines } from '../../db/schema/grn.js';
import { inwards, inwardLines } from '../../db/schema/inward.js';
import { warehouses } from '../../db/schema/facilities.js';
import { bins } from '../../db/schema/storage.js';
import { materials } from '../../db/schema/inventory.js';
import { ncrs } from '../../db/schema/ncr.js';
import {
  lots,
  stockMovements,
  stockPositions,
  stockTransactions,
} from '../../db/schema/stock.js';
import { components } from '../../db/schema/components.js';
import { materialCategories } from '../../db/schema/material-categories.js';
import { bomLineItems, bomQuoteLines, bomQuoteOffers } from '../../db/schema/quotes.js';
import { orderItems } from '../../db/schema/orders.js';
import { fabProjects, sourcingProjects } from '../../db/schema/projects.js';
import {
  createDistributorCategoriesRepository,
  mappedMaterialCategory,
} from '../distributor-categories/index.js';
import { fileComponentUnder, isFilable } from '../inventory/component-category.js';
import { allocateInternalPartNumber } from '../inventory/inventory.repository.js';
import { classifyArrival, type ArrivalFacts } from './iqc.arrival.js';
import { globalUoms } from '../../db/schema/uom.js';
import createHttpError from 'http-errors';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import type { BinPurpose, QualityState } from '../../shared/constants/constants.js';
import {
  DEFAULT_AQL_PLANS,
  DEFAULT_CHECKLISTS,
  DEFAULT_IQC_SETTINGS,
} from './iqc.seed.js';
import type {
  AqlBracket,
  ChecklistItem,
  EntityUsageResult,
  IqcAuditEventType,
  IqcEntityType,
  MaterialKind,
} from './iqc.types.js';

/*
 * What a task shows as its part: the line's MPN, or for a board — which has none — its name.
 *
 * Only a pcb falls back. A component's identity IS its MPN: borrowing its description would put
 * free text where a part number is searched and matched, so an unknown component reads as blank.
 */
const LINE_PART = sql<string | null>`CASE WHEN ${inwardLines.materialKind} = 'pcb'
  THEN coalesce(${inwardLines.mpn}, ${inwardLines.description}) ELSE ${inwardLines.mpn} END`;

/**
 * Resolve the inventory item an arriving package is, creating it if this org has never held it.
 *
 * This is the path `inventory_items.internal_part_number` was written for: "an arriving part
 * nobody has listed still gets a number, where a required user-entered field would fail the
 * delivery." What it is created AS comes from where it was ordered (`classifyArrival`): a fab
 * order arrives as a PCB, an assembly order as an assembly, a sourcing line under its category.
 * Nothing here may throw for a missing classification: an arrival nobody can place is a component
 * under `Oth`, for someone to correct.
 *
 * `mpn` is no longer required. A bare PCB has none, and `name` is what identifies it now.
 */
const resolveItemForArrival = async (
  tx: DbClient,
  orgId: string,
  task: {
    mpn: string | null;
    manufacturer: string | null;
    description: string | null;
    grnLineId: string;
  },
  membershipId: string,
): Promise<{ id: string }> => {
  const mpnKey = task.mpn ? normalizeMpn(task.mpn) : null;
  const name = task.description?.trim() || task.mpn?.trim() || null;
  const kind = classifyArrival(await readArrivalFacts(tx, orgId, task.grnLineId));

  // The org already holds it: the same kind of item, by MPN for a part, by name for anything else
  // (a board or a bracket is ordered under the project's or the line's name, not a part number).
  if (kind.itemType === 'component' ? mpnKey : name) {
    const [existing] = await tx.orm
      .select({ id: materials.id })
      .from(materials)
      .where(
        and(
          eq(materials.orgId, orgId),
          eq(materials.itemType, kind.itemType),
          kind.itemType === 'component'
            ? sql`lower(${materials.specs}->>'mpn') = ${mpnKey}`
            : sql`lower(${materials.name}) = lower(${name})`,
        ),
      )
      .limit(1);
    if (existing) return existing;
  }

  // Pieces is the base unit for anything arriving without a stated one. A part genuinely
  // measured in metres or grams is corrected on the item, which is a one-column edit while it
  // has no movements.
  const [pcs] = await tx.orm
    .select({ id: globalUoms.id })
    .from(globalUoms)
    .where(eq(globalUoms.code, 'uom-pieces'))
    .limit(1);
  if (!pcs) {
    throw createHttpError(500, 'The unit master is missing "Pieces"', {
      code: 'UOM_PIECES_MISSING',
    });
  }

  if (kind.itemType !== 'component') {
    // Not a part: its category is its family (PCB, ASM, MEC…), which the material code prints.
    const materialCode = await allocateInternalPartNumber(
      tx,
      orgId,
      kind.itemType,
      undefined,
    );
    const [created] = await tx.orm
      .insert(materials)
      .values({
        orgId,
        itemType: kind.itemType,
        baseUomId: pcs.id,
        name: name || materialCode,
        specs: kind.specs,
        manufacturer: task.manufacturer,
        materialCode,
        materialCodeKey: materialCode.trim().toLowerCase(),
        createdByMembershipId: membershipId,
      })
      .returning({ id: materials.id });
    return created!;
  }

  /*
   * A component, filed from what is already known: the category its order line carries (chosen
   * by hand on the sourcing project), else one chosen on the project for the same catalogue part,
   * else the one its distributor category maps to, else its category text, else `Oth` for someone
   * to correct. No distributor is called from here — this runs inside the putaway transaction —
   * and an arrival must never fail over a classification.
   */
  const [catalogued] = mpnKey
    ? await tx.orm
        .select({
          id: components.id,
          category: components.category,
          distributorCategoryId: components.distributorCategoryId,
        })
        .from(components)
        .where(eq(components.mpnKey, mpnKey))
        .limit(1)
    : [];
  const chosen =
    kind.categoryCode ??
    (catalogued
      ? (await projectChosenCategory(tx, orgId, task.grnLineId, catalogued.id))?.code
      : undefined);
  const mapped =
    !chosen && catalogued?.distributorCategoryId
      ? await mappedMaterialCategory(
          createDistributorCategoriesRepository(tx),
          catalogued.distributorCategoryId,
        )
      : undefined;
  const category = chosen ?? fileComponentUnder(mapped, catalogued?.category);

  const materialCode = await allocateInternalPartNumber(tx, orgId, 'component', category);
  const [created] = await tx.orm
    .insert(materials)
    .values({
      orgId,
      // Linked like a part created by hand, so it inherits the catalogue's datasheet and HSN.
      componentId: catalogued?.id ?? null,
      itemType: 'component',
      baseUomId: pcs.id,
      // Identity is the IPN plus the name now, so a part with no MPN is still a nameable row.
      name: name || materialCode,
      specs: task.mpn ? { mpn: task.mpn, category } : { category },
      manufacturer: task.manufacturer,
      materialCode,
      materialCodeKey: materialCode.trim().toLowerCase(),
      createdByMembershipId: membershipId,
    })
    .returning({ id: materials.id });
  return created!;
};

/**
 * What the arriving receipt line was ordered as, read along its order chain in one query: the
 * order line's service, and for a sourcing order the BOM line it came from (receipt line -> order
 * item -> quoted offer -> quote line -> BOM line), with that line's category and its project's
 * BOM kind; for a fab order, the board specification. Left joins throughout: a manual receipt
 * has no order line and still arrives.
 */
const readArrivalFacts = async (
  tx: DbClient,
  orgId: string,
  grnLineId: string,
): Promise<ArrivalFacts> => {
  const [row] = await tx.orm
    .select({
      materialKind: inwardLines.materialKind,
      serviceType: orderItems.serviceType,
      categoryCode: materialCategories.code,
      categoryItemType: materialCategories.itemType,
      categoryStatus: materialCategories.status,
      bomType: sourcingProjects.bomType,
      pcbSpecification: fabProjects.pcbSpecification,
    })
    .from(grnLines)
    .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
    .innerJoin(inwards, eq(inwards.id, grnLines.inwardId))
    .leftJoin(orderItems, eq(orderItems.id, inwardLines.orderItemId))
    .leftJoin(
      bomQuoteOffers,
      and(
        eq(orderItems.refType, 'bom_quote_offer'),
        eq(bomQuoteOffers.id, orderItems.refId),
      ),
    )
    .leftJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
    .leftJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
    .leftJoin(
      materialCategories,
      eq(materialCategories.id, bomLineItems.materialCategoryId),
    )
    .leftJoin(sourcingProjects, eq(sourcingProjects.id, inwards.projectId))
    .leftJoin(fabProjects, eq(fabProjects.id, inwards.projectId))
    .where(and(eq(grnLines.id, grnLineId), eq(grnLines.orgId, orgId)))
    .limit(1);
  return {
    materialKind: row?.materialKind ?? null,
    serviceType: row?.serviceType ?? null,
    lineCategory:
      row?.categoryCode && row.categoryItemType && row.categoryStatus
        ? {
            code: row.categoryCode,
            itemType: row.categoryItemType,
            status: row.categoryStatus,
          }
        : null,
    bomType: row?.bomType ?? null,
    pcbSpecification: row?.pcbSpecification ?? null,
  };
};

/**
 * The category someone chose by hand for this part on the sourcing project the delivery was booked
 * against (receipt line -> inward -> project -> its BOM lines for the part). The latest choice
 * wins when the project lists the part twice. None when the inward names no project, nobody chose
 * one, or the choice can no longer take a new part (retired, or not a component category).
 */
const projectChosenCategory = async (
  tx: DbClient,
  orgId: string,
  grnLineId: string,
  componentId: string,
): Promise<{ code: string } | undefined> => {
  const [row] = await tx.orm
    .select({
      code: materialCategories.code,
      itemType: materialCategories.itemType,
      status: materialCategories.status,
    })
    .from(grnLines)
    .innerJoin(inwards, eq(inwards.id, grnLines.inwardId))
    .innerJoin(
      bomLineItems,
      and(
        eq(bomLineItems.projectId, inwards.projectId),
        eq(bomLineItems.orgId, orgId),
        eq(bomLineItems.componentId, componentId),
      ),
    )
    .innerJoin(
      materialCategories,
      eq(materialCategories.id, bomLineItems.materialCategoryId),
    )
    .where(and(eq(grnLines.id, grnLineId), eq(grnLines.orgId, orgId)))
    .orderBy(desc(bomLineItems.updatedAt))
    .limit(1);
  return isFilable(row) ? row : undefined;
};

/**
 * Which warehouse this receipt's stock belongs to, read from the inward the GRN line came from.
 *
 * REFUSES rather than guessing. A quantity names a bin and a bin belongs to one building, so an
 * unset warehouse is a question for whoever booked the delivery in — picking one would put real
 * material in the wrong place, and a putaway is hard to unwind once somebody has walked there.
 */
const resolveReceiptWarehouse = async (
  tx: DbClient,
  orgId: string,
  task: { grnLineId: string; grnNumber: string },
  fallbackWarehouseId?: string,
): Promise<string> => {
  const [row] = await tx.orm
    .select({ inwardId: grnLines.inwardId, warehouseId: inwards.warehouseId })
    .from(grnLines)
    .innerJoin(inwards, eq(inwards.id, grnLines.inwardId))
    .where(and(eq(grnLines.id, task.grnLineId), eq(grnLines.orgId, orgId)))
    .limit(1);

  // The receipt wins where it names one: its other lines have already landed there, and
  // splitting one delivery across buildings by accident is worse than asking twice.
  if (row?.warehouseId) return row.warehouseId;

  if (!fallbackWarehouseId) {
    throw createHttpError(
      422,
      `${task.grnNumber} has no destination warehouse, so its stock has nowhere to land. Choose one when you approve.`,
      { code: 'INWARD_WAREHOUSE_REQUIRED' },
    );
  }

  const [warehouse] = await tx.orm
    .select({ id: warehouses.id })
    .from(warehouses)
    .where(and(eq(warehouses.id, fallbackWarehouseId), eq(warehouses.orgId, orgId)))
    .limit(1);
  if (!warehouse) {
    throw createHttpError(404, 'Warehouse not found', { code: 'WAREHOUSE_NOT_FOUND' });
  }

  // Written back to the RECEIPT, not just used for this line: the next task from the same
  // delivery must land in the same building without asking again, and a receipt that knows where
  // it went is the only place that answer belongs.
  if (row?.inwardId) {
    await tx.orm
      .update(inwards)
      .set({ warehouseId: warehouse.id, updatedAt: new Date() })
      .where(and(eq(inwards.id, row.inwardId), eq(inwards.orgId, orgId)));
  }

  return warehouse.id;
};

const inspectorMembership = alias(memberships, 'task_inspector_membership');
const inspectorUser = alias(users, 'task_inspector_user');
const operatorMembership = alias(memberships, 'task_operator_membership');
const operatorUser = alias(users, 'task_operator_user');
const managerMembership = alias(memberships, 'task_manager_membership');
const managerUser = alias(users, 'task_manager_user');

export type IqcSettingsWithUser = IqcSettingsRow & { updatedByName: string | null };
export type IqcAqlPlanWithUsers = IqcAqlPlanRow & {
  createdByName: string | null;
  updatedByName: string | null;
};
export type IqcChecklistWithDetails = IqcChecklistRow & {
  publishedByName: string | null;
  aqlPlanCode: string | null;
  aqlPlanName: string | null;
};
export type IqcAuditLogWithUser = IqcAuditLogRow & {
  actorName: string | null;
};
/** One shelf this inspection's quantity sits on, as the ledger has it right now. */
export type IqcTaskLocation = {
  binId: string;
  binCode: string;
  // What the bin is for. A receiving bin means the stock has not been put away yet, which the
  // bin code alone does not say.
  binPurpose: BinPurpose | null;
  // The building the bin stands in. A put-away may shelve stock in another warehouse from the
  // one it arrived at, so the bin code alone does not say where it is.
  warehouseId: string;
  warehouseName: string;
  qualityState: QualityState;
  quantity: number;
  lotCode: string | null;
};

export type IqcTaskWithDetails = Omit<
  IqcTaskRow,
  'reinspectionDirective' | 'reinspectionHistory' | 'parameterResults' | 'defectSummary'
> & {
  reinspectionDirective?: string | null;
  reinspectionHistory?: unknown[];
  parameterResults?: unknown[];
  defectSummary?: unknown[];
  grnNumber: string;
  grnId: string;
  // The receipt line the GRN line documents, for what is read through it (the category).
  inwardLineId?: string;
  lineNo: number;
  lotNumber: string | null;
  manufacturingDate?: Date | null;
  expiryDate?: Date | null;
  packagingId: string | null;
  packaging: string | null;
  receivedQty: number;
  acceptedQty?: number | null;
  rejectedQty?: number | null;
  mpn: string;
  manufacturer: string | null;
  materialKind: string;
  // The rest of the part's identity, so an inspector can check the carton against its label
  // without opening the GRN. All read through the joins already here.
  cpn: string | null;
  description: string | null;
  msl: string | null;
  rohsStatus: string | null;
  unit: string | null;
  materialCode?: string | null;
  manufacturerLotCode: string | null;
  vendorName: string | null;
  warehouseId: string | null;
  poNumber: string | null;
  checklistCode: string;
  checklistName: string;
  checklistItems?: unknown[];
  aqlPlanCode: string | null;
  aqlPlanName?: string | null;
  aqlPlanStandard?: string | null;
  aqlPlanInspectionLevel?: string | null;
  aqlPlanBrackets?: unknown[] | null;
  aqlPlanNotes?: string | null;
  assignedInspectorName: string | null;
  inspectedByName: string | null;
  managerApprovedByName: string | null;
};

export const createIqcRepository = (db: DbClient) => {
  // --- Sequence Allocation --------------------------------------------------

  const allocateSequenceNumber = async (
    orgId: string,
    entityType: string,
    prefix: string,
    padLength: number = 2,
  ): Promise<string> => {
    const [row] = await db.orm
      .insert(iqcNumberSequences)
      .values({
        orgId,
        entityType,
        nextValue: 1,
        prefix,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [iqcNumberSequences.orgId, iqcNumberSequences.entityType],
        set: {
          nextValue: sql`${iqcNumberSequences.nextValue} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning({
        value: iqcNumberSequences.nextValue,
        prefix: iqcNumberSequences.prefix,
      });

    return `${row.prefix}${String(row.value).padStart(padLength, '0')}`;
  };

  const allocateChecklistCode = async (
    orgId: string,
    materialKind: string,
  ): Promise<string> => {
    const entityType = `checklist:${materialKind}`;
    let shortKind: string;
    if (materialKind === 'component') shortKind = 'COMP';
    else if (materialKind === 'pcb') shortKind = 'PCB';
    else if (materialKind === 'solder_paste') shortKind = 'SOLD';
    else shortKind = materialKind.slice(0, 4).toUpperCase();

    const prefix = `CL-${shortKind}-`;
    return allocateSequenceNumber(orgId, entityType, prefix, 2);
  };

  const allocateAqlPlanCode = async (orgId: string): Promise<string> => {
    return allocateSequenceNumber(orgId, 'aql_plan', 'AQL-', 2);
  };

  return {
    allocateSequenceNumber,
    allocateChecklistCode,
    allocateAqlPlanCode,

    // --- Settings & Seed ------------------------------------------------------

    getSettings: async (orgId: string): Promise<IqcSettingsWithUser | undefined> => {
      const rows = await db.orm
        .select({
          orgId: iqcSettings.orgId,
          mgrApproval: iqcSettings.mgrApproval,
          updatedByMembershipId: iqcSettings.updatedByMembershipId,
          updatedAt: iqcSettings.updatedAt,
          updatedByName: users.fullName,
        })
        .from(iqcSettings)
        .leftJoin(memberships, eq(memberships.id, iqcSettings.updatedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(eq(iqcSettings.orgId, orgId))
        .limit(1);

      return rows[0];
    },

    upsertSettings: async (
      orgId: string,
      data: { mgrApproval: boolean },
      membershipId?: string | null,
    ): Promise<IqcSettingsRow> => {
      const [row] = await db.orm
        .insert(iqcSettings)
        .values({
          orgId,
          mgrApproval: data.mgrApproval,
          updatedByMembershipId: membershipId ?? null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [iqcSettings.orgId],
          set: {
            mgrApproval: data.mgrApproval,
            updatedByMembershipId: membershipId ?? null,
            updatedAt: new Date(),
          },
        })
        .returning();

      return row;
    },

    isSeeded: async (orgId: string): Promise<boolean> => {
      const rows = await db.orm
        .select({ orgId: iqcSettings.orgId })
        .from(iqcSettings)
        .where(eq(iqcSettings.orgId, orgId))
        .limit(1);

      return rows.length > 0;
    },

    seedDefaults: async (orgId: string, membershipId?: string | null): Promise<void> => {
      await db.transaction(async (tx) => {
        // 1. Settings
        await tx.orm
          .insert(iqcSettings)
          .values({
            orgId,
            mgrApproval: DEFAULT_IQC_SETTINGS.mgrApproval,
            updatedByMembershipId: membershipId ?? null,
          })
          .onConflictDoNothing();

        // 2. AQL Plan
        const insertedPlans = await tx.orm
          .insert(iqcAqlPlans)
          .values(
            DEFAULT_AQL_PLANS.map((plan) => ({
              orgId,
              code: plan.code,
              name: plan.name,
              standard: plan.standard,
              inspectionLevel: plan.inspectionLevel,
              version: plan.version,
              brackets: plan.brackets,
              isActive: plan.isActive,
              effectiveFrom: plan.effectiveFrom,
              effectiveTo: plan.effectiveTo,
              notes: plan.notes,
              createdByMembershipId: membershipId ?? null,
            })),
          )
          .onConflictDoNothing()
          .returning();

        // Look up AQL-GEN-II ID
        const aqlPlanId =
          insertedPlans[0]?.id ??
          (
            await tx.orm
              .select({ id: iqcAqlPlans.id })
              .from(iqcAqlPlans)
              .where(
                and(eq(iqcAqlPlans.orgId, orgId), eq(iqcAqlPlans.code, 'AQL-GEN-II')),
              )
              .limit(1)
          )[0]?.id;

        // 3. Checklists
        await tx.orm
          .insert(iqcChecklists)
          .values(
            DEFAULT_CHECKLISTS.map((cl) => ({
              orgId,
              code: cl.code,
              name: cl.name,
              materialKind: cl.materialKind,
              inspectionMethod: cl.inspectionMethod,
              aqlPlanId: cl.materialKind === 'component' ? (aqlPlanId ?? null) : null,
              version: cl.version,
              versionCode: cl.versionCode,
              items: cl.items,
              itemCount: cl.itemCount,
              isActive: cl.isActive,
              publishedByMembershipId: membershipId ?? null,
            })),
          )
          .onConflictDoNothing();

        // 5. Initial Number Sequences
        await tx.orm
          .insert(iqcNumberSequences)
          .values([
            {
              orgId,
              entityType: 'checklist:component',
              nextValue: DEFAULT_CHECKLISTS.filter((c) => c.materialKind === 'component')
                .length,
              prefix: 'CL-COMP-',
            },
            {
              orgId,
              entityType: 'checklist:pcb',
              nextValue: DEFAULT_CHECKLISTS.filter((c) => c.materialKind === 'pcb')
                .length,
              prefix: 'CL-PCB-',
            },
            {
              orgId,
              entityType: 'checklist:solder_paste',
              nextValue: DEFAULT_CHECKLISTS.filter(
                (c) => c.materialKind === 'solder_paste',
              ).length,
              prefix: 'CL-SOLD-',
            },
            {
              orgId,
              entityType: 'aql_plan',
              nextValue: DEFAULT_AQL_PLANS.length,
              prefix: 'AQL-',
            },
          ])
          .onConflictDoNothing();

        // 6. Initial Audit Log
        await tx.orm.insert(iqcAuditLogs).values({
          orgId,
          eventType: 'setting_updated',
          entityType: 'setting',
          entityId: 'initial_setup',
          createdByMembershipId: membershipId ?? null,
          details: { seeded: true },
          note: 'Initial IQC master data and settings seeded with industry defaults',
        });
      });
    },

    // --- AQL Plans ------------------------------------------------------------

    listAqlPlans: async (orgId: string): Promise<IqcAqlPlanWithUsers[]> => {
      return db.orm
        .select({
          id: iqcAqlPlans.id,
          orgId: iqcAqlPlans.orgId,
          code: iqcAqlPlans.code,
          name: iqcAqlPlans.name,
          standard: iqcAqlPlans.standard,
          inspectionLevel: iqcAqlPlans.inspectionLevel,
          version: iqcAqlPlans.version,
          brackets: iqcAqlPlans.brackets,
          isActive: iqcAqlPlans.isActive,
          effectiveFrom: iqcAqlPlans.effectiveFrom,
          effectiveTo: iqcAqlPlans.effectiveTo,
          notes: iqcAqlPlans.notes,
          createdAt: iqcAqlPlans.createdAt,
          updatedAt: iqcAqlPlans.updatedAt,
          createdByMembershipId: iqcAqlPlans.createdByMembershipId,
          updatedByMembershipId: iqcAqlPlans.updatedByMembershipId,
          createdByName: users.fullName,
          updatedByName: sql<string | null>`null`,
        })
        .from(iqcAqlPlans)
        .leftJoin(memberships, eq(memberships.id, iqcAqlPlans.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(eq(iqcAqlPlans.orgId, orgId))
        .orderBy(desc(iqcAqlPlans.createdAt));
    },

    findAqlPlanById: async (
      orgId: string,
      id: string,
    ): Promise<IqcAqlPlanWithUsers | undefined> => {
      const rows = await db.orm
        .select({
          id: iqcAqlPlans.id,
          orgId: iqcAqlPlans.orgId,
          code: iqcAqlPlans.code,
          name: iqcAqlPlans.name,
          standard: iqcAqlPlans.standard,
          inspectionLevel: iqcAqlPlans.inspectionLevel,
          version: iqcAqlPlans.version,
          brackets: iqcAqlPlans.brackets,
          isActive: iqcAqlPlans.isActive,
          effectiveFrom: iqcAqlPlans.effectiveFrom,
          effectiveTo: iqcAqlPlans.effectiveTo,
          notes: iqcAqlPlans.notes,
          createdAt: iqcAqlPlans.createdAt,
          updatedAt: iqcAqlPlans.updatedAt,
          createdByMembershipId: iqcAqlPlans.createdByMembershipId,
          updatedByMembershipId: iqcAqlPlans.updatedByMembershipId,
          createdByName: users.fullName,
          updatedByName: sql<string | null>`null`,
        })
        .from(iqcAqlPlans)
        .leftJoin(memberships, eq(memberships.id, iqcAqlPlans.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(iqcAqlPlans.orgId, orgId), eq(iqcAqlPlans.id, id)))
        .limit(1);

      return rows[0];
    },

    findAqlPlanByCode: async (
      orgId: string,
      code: string,
    ): Promise<IqcAqlPlanRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(iqcAqlPlans)
        .where(and(eq(iqcAqlPlans.orgId, orgId), eq(iqcAqlPlans.code, code)))
        .limit(1);

      return rows[0];
    },

    createAqlPlan: async (
      orgId: string,
      values: {
        code?: string;
        name: string;
        standard?: string;
        inspectionLevel?: string;
        brackets: AqlBracket[];
        effectiveFrom: string;
        effectiveTo?: string | null;
        notes?: string;
        isActive?: boolean;
      },
      membershipId?: string | null,
    ): Promise<IqcAqlPlanRow> => {
      const code = values.code ?? (await allocateAqlPlanCode(orgId));
      const [row] = await db.orm
        .insert(iqcAqlPlans)
        .values({
          orgId,
          code,
          name: values.name,
          standard: values.standard ?? null,
          inspectionLevel: values.inspectionLevel ?? 'II',
          version: 1,
          brackets: values.brackets,
          effectiveFrom: values.effectiveFrom,
          effectiveTo: values.effectiveTo ?? null,
          notes: values.notes ?? null,
          isActive: values.isActive ?? true,
          createdByMembershipId: membershipId ?? null,
        })
        .returning();

      return row;
    },

    updateAqlPlan: async (
      orgId: string,
      id: string,
      values: {
        name?: string;
        standard?: string;
        inspectionLevel?: string;
        brackets?: AqlBracket[];
        effectiveFrom?: string;
        effectiveTo?: string | null;
        notes?: string;
        isActive?: boolean;
      },
      membershipId?: string | null,
    ): Promise<IqcAqlPlanRow | undefined> => {
      const [row] = await db.orm
        .update(iqcAqlPlans)
        .set({
          ...(values.name !== undefined ? { name: values.name } : {}),
          ...(values.standard !== undefined ? { standard: values.standard } : {}),
          ...(values.inspectionLevel !== undefined
            ? { inspectionLevel: values.inspectionLevel }
            : {}),
          ...(values.brackets !== undefined
            ? {
                brackets: values.brackets,
                version: sql`${iqcAqlPlans.version} + 1`,
              }
            : {}),
          ...(values.effectiveFrom !== undefined
            ? { effectiveFrom: values.effectiveFrom }
            : {}),
          ...(values.effectiveTo !== undefined
            ? { effectiveTo: values.effectiveTo }
            : {}),
          ...(values.notes !== undefined ? { notes: values.notes } : {}),
          ...(values.isActive !== undefined ? { isActive: values.isActive } : {}),
          updatedByMembershipId: membershipId ?? null,
          updatedAt: new Date(),
        })
        .where(and(eq(iqcAqlPlans.orgId, orgId), eq(iqcAqlPlans.id, id)))
        .returning();

      return row;
    },

    deleteAqlPlan: async (orgId: string, id: string): Promise<boolean> => {
      const rows = await db.orm
        .delete(iqcAqlPlans)
        .where(and(eq(iqcAqlPlans.orgId, orgId), eq(iqcAqlPlans.id, id)))
        .returning({ id: iqcAqlPlans.id });

      return rows.length > 0;
    },

    // --- Checklists -----------------------------------------------------------

    listChecklists: async (
      orgId: string,
      filters?: { materialKind?: MaterialKind; isActive?: boolean },
    ): Promise<IqcChecklistWithDetails[]> => {
      const conditions = [eq(iqcChecklists.orgId, orgId)];
      if (filters?.materialKind) {
        conditions.push(eq(iqcChecklists.materialKind, filters.materialKind));
      }
      if (filters?.isActive !== undefined) {
        conditions.push(eq(iqcChecklists.isActive, filters.isActive));
      }

      return db.orm
        .select({
          id: iqcChecklists.id,
          orgId: iqcChecklists.orgId,
          code: iqcChecklists.code,
          name: iqcChecklists.name,
          materialKind: iqcChecklists.materialKind,
          inspectionMethod: iqcChecklists.inspectionMethod,
          aqlPlanId: iqcChecklists.aqlPlanId,
          aqlPlanCode: iqcAqlPlans.code,
          aqlPlanName: iqcAqlPlans.name,
          version: iqcChecklists.version,
          versionCode: iqcChecklists.versionCode,
          items: iqcChecklists.items,
          itemCount: iqcChecklists.itemCount,
          isActive: iqcChecklists.isActive,
          publishedByMembershipId: iqcChecklists.publishedByMembershipId,
          createdAt: iqcChecklists.createdAt,
          updatedAt: iqcChecklists.updatedAt,
          publishedByName: users.fullName,
        })
        .from(iqcChecklists)
        .leftJoin(iqcAqlPlans, eq(iqcAqlPlans.id, iqcChecklists.aqlPlanId))
        .leftJoin(memberships, eq(memberships.id, iqcChecklists.publishedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(and(...conditions))
        .orderBy(desc(iqcChecklists.createdAt));
    },

    findChecklistById: async (
      orgId: string,
      id: string,
    ): Promise<IqcChecklistWithDetails | undefined> => {
      const rows = await db.orm
        .select({
          id: iqcChecklists.id,
          orgId: iqcChecklists.orgId,
          code: iqcChecklists.code,
          name: iqcChecklists.name,
          materialKind: iqcChecklists.materialKind,
          inspectionMethod: iqcChecklists.inspectionMethod,
          aqlPlanId: iqcChecklists.aqlPlanId,
          aqlPlanCode: iqcAqlPlans.code,
          aqlPlanName: iqcAqlPlans.name,
          version: iqcChecklists.version,
          versionCode: iqcChecklists.versionCode,
          items: iqcChecklists.items,
          itemCount: iqcChecklists.itemCount,
          isActive: iqcChecklists.isActive,
          publishedByMembershipId: iqcChecklists.publishedByMembershipId,
          createdAt: iqcChecklists.createdAt,
          updatedAt: iqcChecklists.updatedAt,
          publishedByName: users.fullName,
        })
        .from(iqcChecklists)
        .leftJoin(iqcAqlPlans, eq(iqcAqlPlans.id, iqcChecklists.aqlPlanId))
        .leftJoin(memberships, eq(memberships.id, iqcChecklists.publishedByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(iqcChecklists.orgId, orgId), eq(iqcChecklists.id, id)))
        .limit(1);

      return rows[0];
    },

    findLatestChecklistByCode: async (
      orgId: string,
      code: string,
    ): Promise<IqcChecklistRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(iqcChecklists)
        .where(and(eq(iqcChecklists.orgId, orgId), eq(iqcChecklists.code, code)))
        .orderBy(desc(iqcChecklists.version))
        .limit(1);

      return rows[0];
    },

    createChecklist: async (
      orgId: string,
      values: {
        code?: string;
        name: string;
        materialKind: MaterialKind;
        inspectionMethod?: string;
        aqlPlanId?: string | null;
        version?: number;
        versionCode?: string;
        items: ChecklistItem[];
        isActive?: boolean;
      },
      membershipId?: string | null,
    ): Promise<IqcChecklistRow> => {
      const code =
        values.code ?? (await allocateChecklistCode(orgId, values.materialKind));
      const version = values.version ?? 1;
      const versionCode = values.versionCode ?? `${code} v${version}`;
      const items = values.items.map((it, idx) => ({
        ...it,
        id: it.id || `CLI-${String(idx + 1).padStart(2, '0')}`,
      }));

      const [row] = await db.orm
        .insert(iqcChecklists)
        .values({
          orgId,
          code,
          name: values.name,
          materialKind: values.materialKind,
          inspectionMethod: values.inspectionMethod ?? 'sample_based',
          aqlPlanId: values.aqlPlanId ?? null,
          version,
          versionCode,
          items,
          itemCount: items.length,
          isActive: values.isActive ?? true,
          publishedByMembershipId: membershipId ?? null,
        })
        .returning();

      return row;
    },

    updateChecklist: async (
      orgId: string,
      id: string,
      values: {
        name?: string;
        inspectionMethod?: string;
        aqlPlanId?: string | null;
        items?: ChecklistItem[];
        isActive?: boolean;
        publishedByMembershipId?: string | null;
      },
    ): Promise<IqcChecklistRow | undefined> => {
      const [row] = await db.orm
        .update(iqcChecklists)
        .set({
          ...(values.name !== undefined ? { name: values.name } : {}),
          ...(values.inspectionMethod !== undefined
            ? { inspectionMethod: values.inspectionMethod }
            : {}),
          ...(values.aqlPlanId !== undefined ? { aqlPlanId: values.aqlPlanId } : {}),
          ...(values.items !== undefined
            ? { items: values.items, itemCount: values.items.length }
            : {}),
          ...(values.isActive !== undefined ? { isActive: values.isActive } : {}),
          ...(values.publishedByMembershipId !== undefined
            ? { publishedByMembershipId: values.publishedByMembershipId }
            : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(iqcChecklists.orgId, orgId), eq(iqcChecklists.id, id)))
        .returning();

      return row;
    },

    deleteChecklist: async (orgId: string, id: string): Promise<boolean> => {
      const rows = await db.orm
        .delete(iqcChecklists)
        .where(and(eq(iqcChecklists.orgId, orgId), eq(iqcChecklists.id, id)))
        .returning({ id: iqcChecklists.id });

      return rows.length > 0;
    },

    // --- Safe Usage Checks ----------------------------------------------------

    checkAqlPlanUsage: async (
      orgId: string,
      planId: string,
    ): Promise<EntityUsageResult> => {
      const checklists = await db.orm
        .select({ code: iqcChecklists.code, name: iqcChecklists.name })
        .from(iqcChecklists)
        .where(and(eq(iqcChecklists.orgId, orgId), eq(iqcChecklists.aqlPlanId, planId)));

      const references = checklists.map((c) => `Checklist: ${c.code}`);
      return {
        isUsed: references.length > 0,
        references,
      };
    },

    checkChecklistUsage: async (
      _orgId: string,
      _checklistId: string,
    ): Promise<EntityUsageResult> => {
      return {
        isUsed: false,
        references: [],
      };
    },

    // --- Audit Logs -----------------------------------------------------------

    insertAuditLog: async (
      orgId: string,
      data: {
        eventType: IqcAuditEventType;
        entityType: IqcEntityType;
        entityId: string;
        createdByMembershipId?: string | null;
        details?: unknown;
        note?: string | null;
      },
    ): Promise<void> => {
      await db.orm.insert(iqcAuditLogs).values({
        orgId,
        eventType: data.eventType,
        entityType: data.entityType,
        entityId: data.entityId,
        createdByMembershipId: data.createdByMembershipId ?? null,
        details: data.details ?? null,
        note: data.note ?? null,
      });
    },

    listAuditLogs: async (
      orgId: string,
      opts: {
        eventType?: string;
        entityType?: string;
        entityId?: string;
        limit: number;
        offset: number;
      },
    ): Promise<{ rows: IqcAuditLogWithUser[]; total: number }> => {
      const conditions = [eq(iqcAuditLogs.orgId, orgId)];
      if (opts.eventType) {
        conditions.push(eq(iqcAuditLogs.eventType, opts.eventType));
      }
      if (opts.entityType) {
        conditions.push(eq(iqcAuditLogs.entityType, opts.entityType));
      }
      if (opts.entityId) {
        conditions.push(eq(iqcAuditLogs.entityId, opts.entityId));
      }

      const scope = and(...conditions);

      const [rows, [{ total }]] = await Promise.all([
        db.orm
          .select({
            id: iqcAuditLogs.id,
            orgId: iqcAuditLogs.orgId,
            eventType: iqcAuditLogs.eventType,
            entityType: iqcAuditLogs.entityType,
            entityId: iqcAuditLogs.entityId,
            createdByMembershipId: iqcAuditLogs.createdByMembershipId,
            details: iqcAuditLogs.details,
            note: iqcAuditLogs.note,
            createdAt: iqcAuditLogs.createdAt,
            actorName: users.fullName,
          })
          .from(iqcAuditLogs)
          .leftJoin(memberships, eq(memberships.id, iqcAuditLogs.createdByMembershipId))
          .leftJoin(users, eq(users.id, memberships.userId))
          .where(scope)
          .orderBy(desc(iqcAuditLogs.createdAt), desc(iqcAuditLogs.id))
          .limit(opts.limit)
          .offset(opts.offset),
        db.orm
          .select({ total: sql<number>`count(*)::int` })
          .from(iqcAuditLogs)
          .where(scope),
      ]);

      return { rows, total };
    },

    // --- Tasks & Bench Execution ----------------------------------------------

    findGrnStatus: async (orgId: string, grnId: string): Promise<string | undefined> => {
      const [row] = await db.orm
        .select({ status: grns.status })
        .from(grns)
        .where(and(eq(grns.id, grnId), eq(grns.orgId, orgId)))
        .limit(1);
      return row?.status;
    },

    /**
     * `IQC-<year>-<n>`, with the counter restarting every year.
     *
     * One sequence row PER YEAR. The single `task` row this replaced stored its prefix on first
     * insert and only ever incremented, so every task after 31 December still read as the first
     * year and the count never restarted.
     *
     * A year's row starts after the legacy row when that row was counting the same year — the
     * numbers it already issued must not be issued again.
     */
    allocateTaskNumber: async (orgId: string): Promise<string> => {
      const prefix = `IQC-${new Date().getFullYear()}-`;
      const entityType = `task:${prefix}`;
      const [row] = await db.orm
        .insert(iqcNumberSequences)
        .values({
          orgId,
          entityType,
          nextValue: sql`coalesce((
            select s.next_value + 1 from iqc_number_sequences s
             where s.org_id = ${orgId} and s.entity_type = 'task' and s.prefix = ${prefix}
          ), 1)`,
          prefix,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [iqcNumberSequences.orgId, iqcNumberSequences.entityType],
          set: {
            nextValue: sql`${iqcNumberSequences.nextValue} + 1`,
            updatedAt: new Date(),
          },
        })
        .returning({ value: iqcNumberSequences.nextValue });
      return `${prefix}${String(row!.value).padStart(5, '0')}`;
    },

    findTaskById: async (
      orgId: string,
      taskId: string,
    ): Promise<IqcTaskWithDetails | null> => {
      const rows = await db.orm
        .select({
          id: iqcTasks.id,
          orgId: iqcTasks.orgId,
          taskNumber: iqcTasks.taskNumber,
          grnLineId: iqcTasks.grnLineId,
          checklistId: iqcTasks.checklistId,
          aqlPlanId: iqcTasks.aqlPlanId,
          inspectionMethod: iqcTasks.inspectionMethod,
          sampleSize: iqcTasks.sampleSize,
          requiredInspQty: iqcTasks.requiredInspQty,
          inspectedQty: iqcTasks.inspectedQty,
          passedQty: iqcTasks.passedQty,
          failedQty: iqcTasks.failedQty,
          status: iqcTasks.status,
          qualityHold: iqcTasks.qualityHold,
          assignedInspectorMembershipId: iqcTasks.assignedInspectorMembershipId,
          dueDate: iqcTasks.dueDate,
          inspectedByMembershipId: iqcTasks.inspectedByMembershipId,
          inspectedAt: iqcTasks.inspectedAt,
          managerApprovedByMembershipId: iqcTasks.managerApprovedByMembershipId,
          managerApprovedAt: iqcTasks.managerApprovedAt,
          managerNotes: iqcTasks.managerNotes,
          reinspectionCount: iqcTasks.reinspectionCount,
          reinspectionDirective: iqcTasks.reinspectionDirective,
          reinspectionHistory: iqcTasks.reinspectionHistory,
          parameterResults: iqcTasks.parameterResults,
          defectSummary: iqcTasks.defectSummary,
          createdAt: iqcTasks.createdAt,
          updatedAt: iqcTasks.updatedAt,
          grnNumber: grns.grnNumber,
          grnId: grns.id,
          inwardLineId: grnLines.inwardLineId,
          lineNo: grnLines.lineNo,
          lotNumber: grnLines.lotNumber,
          manufacturingDate: grnLines.manufacturingDate,
          expiryDate: grnLines.expiryDate,
          packagingId: grnLines.packagingId,
          // The form's NAME, so the response keeps exposing a readable string after the
          // column became an id. Explicitly aliased inside the subquery: an unqualified
          // column in a select-list subquery resolves against the OUTER query first, which
          // is how a count in this repo once silently returned the wrong table's rows.
          packaging: sql<
            string | null
          >`(SELECT p.name FROM global_packagings p WHERE p.id = ${grnLines.packagingId})`,
          receivedQty: grnLines.receivedQty,
          acceptedQty: grnLines.acceptedQty,
          rejectedQty: grnLines.rejectedQty,
          mpn: sql<string>`coalesce(${LINE_PART}, '')`,
          manufacturer: inwardLines.manufacturer,
          materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
          cpn: inwardLines.cpn,
          description: inwardLines.description,
          msl: inwardLines.msl,
          rohsStatus: inwardLines.rohsStatus,
          unit: inwardLines.unit,
          manufacturerLotCode: grnLines.manufacturerLotCode,
          vendorName: inwards.vendorName,
          warehouseId: inwards.warehouseId,
          poNumber: inwards.poNumber,
          checklistCode: iqcChecklists.code,
          checklistName: iqcChecklists.name,
          checklistItems: iqcChecklists.items,
          aqlPlanCode: iqcAqlPlans.code,
          aqlPlanName: iqcAqlPlans.name,
          aqlPlanStandard: iqcAqlPlans.standard,
          aqlPlanInspectionLevel: iqcAqlPlans.inspectionLevel,
          aqlPlanBrackets: iqcAqlPlans.brackets,
          aqlPlanNotes: iqcAqlPlans.notes,
          assignedInspectorName: inspectorUser.fullName,
          inspectedByName: operatorUser.fullName,
          managerApprovedByName: managerUser.fullName,
        })
        .from(iqcTasks)
        .innerJoin(grnLines, eq(grnLines.id, iqcTasks.grnLineId))
        .innerJoin(grns, eq(grns.id, grnLines.grnId))
        .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
        .innerJoin(inwards, eq(inwards.id, grns.inwardId))
        .innerJoin(iqcChecklists, eq(iqcChecklists.id, iqcTasks.checklistId))
        .leftJoin(iqcAqlPlans, eq(iqcAqlPlans.id, iqcTasks.aqlPlanId))
        .leftJoin(
          inspectorMembership,
          eq(inspectorMembership.id, iqcTasks.assignedInspectorMembershipId),
        )
        .leftJoin(inspectorUser, eq(inspectorUser.id, inspectorMembership.userId))
        .leftJoin(
          operatorMembership,
          eq(operatorMembership.id, iqcTasks.inspectedByMembershipId),
        )
        .leftJoin(operatorUser, eq(operatorUser.id, operatorMembership.userId))
        .leftJoin(
          managerMembership,
          eq(managerMembership.id, iqcTasks.managerApprovedByMembershipId),
        )
        .leftJoin(managerUser, eq(managerUser.id, managerMembership.userId))
        .where(and(eq(iqcTasks.id, taskId), eq(iqcTasks.orgId, orgId)))
        .limit(1);

      return (rows[0] as IqcTaskWithDetails) ?? null;
    },

    /**
     * Where the task's NCRs stand: the number of one still open, and how many failed units
     * closed NCRs have already taken out of quarantine.
     *
     * An NCR closed before the verdict disposes of the failed units straight from quarantine, so
     * the verdict must not move them a second time. Only postings made after the current
     * inspection count: a closed NCR from an earlier round judged units that were re-inspected.
     */
    findNcrHoldForTask: async (
      orgId: string,
      taskId: string,
    ): Promise<{ openNcrNumber: string | null; settledQty: number }> => {
      const [openNcrs, settled] = await Promise.all([
        db.orm
          .select({ ncrNumber: ncrs.ncrNumber })
          .from(ncrs)
          .where(
            and(
              eq(ncrs.orgId, orgId),
              eq(ncrs.iqcTaskId, taskId),
              inArray(ncrs.status, ['open', 'disposition_approved']),
            ),
          )
          .orderBy(asc(ncrs.createdAt))
          .limit(1),
        db.orm
          .select({
            // Withdrawals are negative legs, so the units taken out are the negated sum.
            qty: sql<number>`coalesce(-sum(${stockMovements.quantity}), 0)::int`,
          })
          .from(ncrs)
          .innerJoin(
            iqcTasks,
            and(eq(iqcTasks.id, ncrs.iqcTaskId), eq(iqcTasks.orgId, ncrs.orgId)),
          )
          .innerJoin(
            stockTransactions,
            and(
              eq(stockTransactions.orgId, ncrs.orgId),
              eq(stockTransactions.sourceType, 'ncr'),
              eq(stockTransactions.sourceId, ncrs.id),
            ),
          )
          .innerJoin(
            stockMovements,
            and(
              eq(stockMovements.transactionId, stockTransactions.id),
              eq(stockMovements.orgId, stockTransactions.orgId),
            ),
          )
          .where(
            and(
              eq(ncrs.orgId, orgId),
              eq(ncrs.iqcTaskId, taskId),
              eq(stockMovements.qualityState, 'quarantine'),
              lt(stockMovements.quantity, 0),
              or(
                isNull(iqcTasks.inspectedAt),
                gte(stockTransactions.postedAt, iqcTasks.inspectedAt),
              ),
            ),
          ),
      ]);
      return {
        openNcrNumber: openNcrs[0]?.ncrNumber ?? null,
        settledQty: settled[0]?.qty ?? 0,
      };
    },

    /**
     * The item this inspection was filed under, and where its quantity sits NOW.
     *
     * Read from the LEDGER, not from the task: a task records a verdict, not a shelf, and the
     * quantity moves after approval. Joining current positions back through the postings this
     * task made keeps the answer live, where a bin stored on the task would go stale the first
     * time somebody shelved it properly.
     *
     * Before approval there are no postings, so the IPN falls back to an MPN match — the part may
     * already be listed even though this delivery of it has not been released yet.
     */
    findTaskPlacement: async (
      orgId: string,
      taskId: string,
      mpn: string | null,
    ): Promise<{ ipn: string | null; locations: IqcTaskLocation[] }> => {
      const rows = await db.orm
        .selectDistinct({
          materialCode: materials.materialCode,
          binId: bins.id,
          binCode: bins.binCode,
          binPurpose: bins.purpose,
          warehouseId: warehouses.id,
          warehouseName: warehouses.name,
          qualityState: stockPositions.qualityState,
          quantity: stockPositions.quantity,
          lotCode: lots.lotCode,
        })
        .from(stockTransactions)
        .innerJoin(
          stockMovements,
          and(
            eq(stockMovements.transactionId, stockTransactions.id),
            eq(stockMovements.orgId, stockTransactions.orgId),
            gt(stockMovements.quantity, 0),
          ),
        )
        /*
         * Matched on the LOT, not on the bin the task posted to. A put-away moves the quantity
         * off the receiving shelf within minutes of approval, so keying on that bin reported
         * "nowhere" for exactly the deliveries that had been shelved properly. The lot is what
         * survives the move. IS NOT DISTINCT FROM so an untracked item's NULL lot still matches.
         */
        .innerJoin(
          stockPositions,
          and(
            eq(stockPositions.orgId, stockMovements.orgId),
            eq(stockPositions.materialId, stockMovements.materialId),
            sql`${stockPositions.lotId} IS NOT DISTINCT FROM ${stockMovements.lotId}`,
          ),
        )
        .innerJoin(bins, eq(bins.id, stockPositions.binId))
        .innerJoin(warehouses, eq(warehouses.id, bins.warehouseId))
        .innerJoin(materials, eq(materials.id, stockPositions.materialId))
        .leftJoin(lots, eq(lots.id, stockPositions.lotId))
        .where(
          and(
            eq(stockTransactions.orgId, orgId),
            eq(stockTransactions.sourceType, 'iqc_task'),
            eq(stockTransactions.sourceId, taskId),
            gt(stockPositions.quantity, 0),
          ),
        )
        .orderBy(bins.binCode);

      const locations = rows.map(
        ({ materialCode: _materialCode, ...location }) => location,
      );
      if (rows[0]) return { ipn: rows[0].materialCode, locations };

      const mpnKey = mpn ? normalizeMpn(mpn) : null;
      if (!mpnKey) return { ipn: null, locations };
      const [listed] = await db.orm
        .select({ materialCode: materials.materialCode })
        .from(materials)
        .where(
          and(
            eq(materials.orgId, orgId),
            sql`lower(${materials.specs}->>'mpn') = ${mpnKey}`,
          ),
        )
        .limit(1);
      return { ipn: listed?.materialCode ?? null, locations };
    },

    findTaskRowById: async (
      orgId: string,
      taskId: string,
    ): Promise<IqcTaskRow | null> => {
      const [task] = await db.orm
        .select()
        .from(iqcTasks)
        .where(and(eq(iqcTasks.id, taskId), eq(iqcTasks.orgId, orgId)))
        .limit(1);
      return task ?? null;
    },

    findTaskByGrnLineId: async (
      orgId: string,
      grnLineId: string,
    ): Promise<IqcTaskRow | null> => {
      const [task] = await db.orm
        .select()
        .from(iqcTasks)
        .where(and(eq(iqcTasks.orgId, orgId), eq(iqcTasks.grnLineId, grnLineId)))
        .limit(1);
      return task ?? null;
    },

    listTasks: async (
      orgId: string,
      opts: {
        status?: string;
        grnId?: string;
        mpn?: string;
        search?: string;
        limit: number;
        offset: number;
      },
    ): Promise<{ rows: IqcTaskWithDetails[]; total: number }> => {
      const conditions = [eq(iqcTasks.orgId, orgId)];

      if (opts.status) {
        conditions.push(eq(iqcTasks.status, opts.status));
      }
      if (opts.grnId) {
        conditions.push(eq(grnLines.grnId, opts.grnId));
      }
      if (opts.mpn) {
        conditions.push(ilike(LINE_PART, `%${opts.mpn}%`));
      }
      if (opts.search) {
        const searchPattern = `%${opts.search}%`;
        conditions.push(
          or(
            ilike(iqcTasks.taskNumber, searchPattern),
            ilike(LINE_PART, searchPattern),
            ilike(grnLines.lotNumber, searchPattern),
            ilike(grns.grnNumber, searchPattern),
          )!,
        );
      }

      const scope = and(...conditions);

      const needsJoinsForCount = !!(opts.grnId || opts.mpn || opts.search);
      const countQuery = needsJoinsForCount
        ? db.orm
            .select({ total: sql<number>`count(*)::int` })
            .from(iqcTasks)
            .innerJoin(grnLines, eq(grnLines.id, iqcTasks.grnLineId))
            .innerJoin(grns, eq(grns.id, grnLines.grnId))
            .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
            .innerJoin(inwards, eq(inwards.id, grns.inwardId))
            .where(scope)
        : db.orm
            .select({ total: sql<number>`count(*)::int` })
            .from(iqcTasks)
            .where(scope);

      const [rows, [{ total }]] = await Promise.all([
        db.orm
          .select({
            id: iqcTasks.id,
            orgId: iqcTasks.orgId,
            taskNumber: iqcTasks.taskNumber,
            grnLineId: iqcTasks.grnLineId,
            checklistId: iqcTasks.checklistId,
            aqlPlanId: iqcTasks.aqlPlanId,
            inspectionMethod: iqcTasks.inspectionMethod,
            sampleSize: iqcTasks.sampleSize,
            requiredInspQty: iqcTasks.requiredInspQty,
            inspectedQty: iqcTasks.inspectedQty,
            passedQty: iqcTasks.passedQty,
            failedQty: iqcTasks.failedQty,
            status: iqcTasks.status,
            qualityHold: iqcTasks.qualityHold,
            assignedInspectorMembershipId: iqcTasks.assignedInspectorMembershipId,
            dueDate: iqcTasks.dueDate,
            inspectedByMembershipId: iqcTasks.inspectedByMembershipId,
            inspectedAt: iqcTasks.inspectedAt,
            managerApprovedByMembershipId: iqcTasks.managerApprovedByMembershipId,
            managerApprovedAt: iqcTasks.managerApprovedAt,
            managerNotes: iqcTasks.managerNotes,
            reinspectionCount: iqcTasks.reinspectionCount,
            createdAt: iqcTasks.createdAt,
            updatedAt: iqcTasks.updatedAt,
            grnNumber: grns.grnNumber,
            grnId: grns.id,
            lineNo: grnLines.lineNo,
            lotNumber: grnLines.lotNumber,
            // The receipt posted from this list resolves its lot by this code before the
            // supplier's; without it the receipt and the release land in different lots.
            manufacturerLotCode: grnLines.manufacturerLotCode,
            manufacturingDate: grnLines.manufacturingDate,
            expiryDate: grnLines.expiryDate,
            packagingId: grnLines.packagingId,
            packaging: sql<
              string | null
            >`(SELECT p.name FROM global_packagings p WHERE p.id = ${grnLines.packagingId})`,
            receivedQty: grnLines.receivedQty,
            acceptedQty: grnLines.acceptedQty,
            rejectedQty: grnLines.rejectedQty,
            mpn: sql<string>`coalesce(${LINE_PART}, '')`,
            manufacturer: inwardLines.manufacturer,
            materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
            vendorName: inwards.vendorName,
            warehouseId: inwards.warehouseId,
            poNumber: inwards.poNumber,
            checklistCode: iqcChecklists.code,
            checklistName: iqcChecklists.name,
            aqlPlanCode: iqcAqlPlans.code,
            assignedInspectorName: inspectorUser.fullName,
            inspectedByName: operatorUser.fullName,
            managerApprovedByName: managerUser.fullName,
          })
          .from(iqcTasks)
          .innerJoin(grnLines, eq(grnLines.id, iqcTasks.grnLineId))
          .innerJoin(grns, eq(grns.id, grnLines.grnId))
          .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
          .innerJoin(inwards, eq(inwards.id, grns.inwardId))
          .innerJoin(iqcChecklists, eq(iqcChecklists.id, iqcTasks.checklistId))
          .leftJoin(iqcAqlPlans, eq(iqcAqlPlans.id, iqcTasks.aqlPlanId))
          .leftJoin(
            inspectorMembership,
            eq(inspectorMembership.id, iqcTasks.assignedInspectorMembershipId),
          )
          .leftJoin(inspectorUser, eq(inspectorUser.id, inspectorMembership.userId))
          .leftJoin(
            operatorMembership,
            eq(operatorMembership.id, iqcTasks.inspectedByMembershipId),
          )
          .leftJoin(operatorUser, eq(operatorUser.id, operatorMembership.userId))
          .leftJoin(
            managerMembership,
            eq(managerMembership.id, iqcTasks.managerApprovedByMembershipId),
          )
          .leftJoin(managerUser, eq(managerUser.id, managerMembership.userId))
          .where(scope)
          .orderBy(desc(iqcTasks.createdAt), desc(iqcTasks.id))
          .limit(opts.limit)
          .offset(opts.offset),
        countQuery,
      ]);

      return { rows: rows as IqcTaskWithDetails[], total };
    },

    getTasksSummary: async (orgId: string) => {
      const rows = await db.orm
        .select({
          status: iqcTasks.status,
          qualityHold: iqcTasks.qualityHold,
          count: sql<number>`count(*)::int`,
        })
        .from(iqcTasks)
        .where(eq(iqcTasks.orgId, orgId))
        .groupBy(iqcTasks.status, iqcTasks.qualityHold);

      let all = 0;
      let awaitingIqc = 0;
      let inProgress = 0;
      let pendingApproval = 0;
      let approved = 0;
      let rejected = 0;
      let qualityHold = 0;

      for (const r of rows) {
        all += r.count;
        if (r.qualityHold) qualityHold += r.count;
        if (r.status === 'awaiting_iqc') awaitingIqc += r.count;
        else if (r.status === 'in_progress') inProgress += r.count;
        else if (r.status === 'pending_approval' || r.status === 'reinspection_requested')
          pendingApproval += r.count;
        else if (r.status === 'approved') approved += r.count;
        else if (r.status === 'rejected') rejected += r.count;
      }

      return {
        all,
        awaitingIqc,
        inProgress,
        pendingApproval,
        approved,
        rejected,
        qualityHold,
      };
    },

    createTask: async (
      data: {
        orgId: string;
        taskNumber: string;
        grnLineId: string;
        checklistId: string;
        aqlPlanId?: string | null;
        inspectionMethod: string;
        sampleSize?: number | null;
        requiredInspQty: number;
        status?: string;
        qualityHold?: boolean;
        assignedInspectorMembershipId?: string | null;
        dueDate?: Date | null;
      },
      txClient: DbClient = db,
    ): Promise<IqcTaskRow> => {
      const [task] = await txClient.orm
        .insert(iqcTasks)
        .values({
          orgId: data.orgId,
          taskNumber: data.taskNumber,
          grnLineId: data.grnLineId,
          checklistId: data.checklistId,
          aqlPlanId: data.aqlPlanId ?? null,
          inspectionMethod: data.inspectionMethod,
          sampleSize: data.sampleSize ?? null,
          requiredInspQty: data.requiredInspQty,
          status: data.status ?? 'awaiting_iqc',
          qualityHold: data.qualityHold ?? true,
          assignedInspectorMembershipId: data.assignedInspectorMembershipId ?? null,
          dueDate: data.dueDate ?? null,
        })
        .returning();
      return task;
    },

    updateTask: async (
      orgId: string,
      taskId: string,
      patch: Partial<{
        inspectionMethod: string;
        aqlPlanId: string | null;
        sampleSize: number | null;
        requiredInspQty: number;
        status: string;
        qualityHold: boolean;
        assignedInspectorMembershipId: string | null;
        dueDate: Date | null;
        inspectedByMembershipId: string | null;
        inspectedAt: Date | null;
        managerApprovedByMembershipId: string | null;
        managerApprovedAt: Date | null;
        managerNotes: string | null;
        inspectedQty: number;
        passedQty: number;
        failedQty: number;
        reinspectionCount: number;
        reinspectionDirective: string | null;
        reinspectionHistory: unknown[];
        parameterResults: unknown[];
        defectSummary: unknown[];
      }>,
      txClient: DbClient = db,
    ): Promise<IqcTaskRow | null> => {
      const [updated] = await txClient.orm
        .update(iqcTasks)
        .set({
          ...patch,
          updatedAt: new Date(),
        })
        .where(and(eq(iqcTasks.id, taskId), eq(iqcTasks.orgId, orgId)))
        .returning();
      return updated ?? null;
    },

    deleteTask: async (orgId: string, taskId: string): Promise<boolean> => {
      await db.orm
        .delete(iqcTasks)
        .where(and(eq(iqcTasks.id, taskId), eq(iqcTasks.orgId, orgId)));
      return true;
    },

    findDefaultChecklistForKind: async (
      orgId: string,
      kind: MaterialKind,
    ): Promise<IqcChecklistRow | null> => {
      const [checklist] = await db.orm
        .select()
        .from(iqcChecklists)
        .where(
          and(
            eq(iqcChecklists.orgId, orgId),
            eq(iqcChecklists.materialKind, kind),
            eq(iqcChecklists.isActive, true),
          ),
        )
        .orderBy(desc(iqcChecklists.version))
        .limit(1);
      return checklist ?? null;
    },

    findGrnLinesForTaskCreation: async (orgId: string, grnId: string) => {
      return db.orm
        .select({
          grnLineId: grnLines.id,
          lineNo: grnLines.lineNo,
          lotNumber: grnLines.lotNumber,
          packagingId: grnLines.packagingId,
          // The form's NAME, so the response keeps exposing a readable string after the
          // column became an id. Explicitly aliased inside the subquery: an unqualified
          // column in a select-list subquery resolves against the OUTER query first, which
          // is how a count in this repo once silently returned the wrong table's rows.
          packaging: sql<
            string | null
          >`(SELECT p.name FROM global_packagings p WHERE p.id = ${grnLines.packagingId})`,
          receivedQty: grnLines.receivedQty,
          acceptedQty: grnLines.acceptedQty,
          rejectedQty: grnLines.rejectedQty,
          mpn: LINE_PART,
          materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
          inwardLineId: inwardLines.id,
        })
        .from(grnLines)
        .innerJoin(inwardLines, eq(inwardLines.id, grnLines.inwardLineId))
        .where(and(eq(grnLines.grnId, grnId), eq(grnLines.orgId, orgId)));
    },

    updateGrnLineVerdict: async (
      orgId: string,
      grnLineId: string,
      acceptedQty: number,
      rejectedQty: number,
      txClient: DbClient = db,
    ) => {
      return txClient.orm
        .update(grnLines)
        .set({
          acceptedQty,
          rejectedQty,
          updatedAt: new Date(),
        })
        .where(and(eq(grnLines.id, grnLineId), eq(grnLines.orgId, orgId)));
    },

    /**
     * Apply the inspector's verdict to the task and to the GRN line it judged.
     *
     * DB WRITES ONLY. Posting the stock that follows a release is business logic and lives in
     * `iqc.service`, which opens the transaction and calls the stock service inside it — a
     * repository that reached for a service would invert the layering, and this function used to
     * do exactly that.
     *
     * `txClient` is required rather than defaulted: the task update and the stock legs must land
     * in one transaction, so a caller that forgot to open one would silently write half a release.
     */
    applyReleaseToTask: async (
      orgId: string,
      taskId: string,
      patch: {
        status: string;
        qualityHold: boolean;
        managerApprovedByMembershipId?: string | null;
        managerApprovedAt?: Date | null;
        managerNotes?: string | null;
      },
      grnLineVerdict: { grnLineId: string; acceptedQty: number; rejectedQty: number },
      txClient: DbClient,
    ): Promise<IqcTaskRow | null> => {
      const [updated] = await txClient.orm
        .update(iqcTasks)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(iqcTasks.id, taskId), eq(iqcTasks.orgId, orgId)))
        .returning();

      await txClient.orm
        .update(grnLines)
        .set({
          acceptedQty: grnLineVerdict.acceptedQty,
          rejectedQty: grnLineVerdict.rejectedQty,
          updatedAt: new Date(),
        })
        .where(and(eq(grnLines.id, grnLineVerdict.grnLineId), eq(grnLines.orgId, orgId)));

      return updated ?? null;
    },

    /**
     * Resolve WHAT arrived and WHERE it belongs, so the service can post it.
     *
     * Both halves are reads (plus the item insert that an unlisted arrival needs), which is why
     * they sit in the repository; deciding what to do with the answer is the service's job.
     */
    /** The shelf an approval wants the passed quantity put into. Org-scoped. */
    findBin: async (orgId: string, binId: string, txClient: DbClient) => {
      const [bin] = await txClient.orm
        .select({
          id: bins.id,
          warehouseId: bins.warehouseId,
          purpose: bins.purpose,
          status: bins.status,
        })
        .from(bins)
        .where(and(eq(bins.id, binId), eq(bins.orgId, orgId)))
        .limit(1);
      return bin;
    },

    resolveArrivalContext: async (
      orgId: string,
      task: IqcTaskWithDetails,
      membershipId: string,
      txClient: DbClient,
      fallbackWarehouseId?: string,
    ): Promise<{ itemId: string; warehouseId: string }> => {
      const item = await resolveItemForArrival(txClient, orgId, task, membershipId);
      const warehouseId = await resolveReceiptWarehouse(
        txClient,
        orgId,
        task,
        fallbackWarehouseId,
      );
      return { itemId: item.id, warehouseId };
    },
  };
};

export type IqcRepository = ReturnType<typeof createIqcRepository>;
