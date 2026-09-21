import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  iqcAqlPlans,
  iqcAuditLogs,
  iqcChecklists,
  iqcFailureReasons,
  iqcNumberSequences,
  iqcSettings,
  iqcTasks,
  type IqcAqlPlanRow,
  type IqcAuditLogRow,
  type IqcChecklistRow,
  type IqcFailureReasonRow,
  type IqcSettingsRow,
  type IqcTaskRow,
} from '../../db/schema/iqc.js';
import { memberships, users } from '../../db/schema/identity.js';
import { grns, grnLines } from '../../db/schema/grn.js';
import { inwards, inwardLines } from '../../db/schema/inward.js';
import {
  inventoryItems,
  inventoryItemPackagings,
  inventoryItemEvents,
} from '../../db/schema/inventory.js';
import { allocateInternalPartNumber } from '../inventory/inventory.repository.js';
import { normalizeMpn } from '../../shared/helpers/helpers.js';
import {
  DEFAULT_AQL_PLANS,
  DEFAULT_CHECKLISTS,
  DEFAULT_FAILURE_REASONS,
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
  lineNo: number;
  lotNumber: string | null;
  manufacturingDate?: Date | null;
  expiryDate?: Date | null;
  packaging: string | null;
  receivedQty: number;
  acceptedQty?: number | null;
  rejectedQty?: number | null;
  mpn: string;
  manufacturer: string | null;
  materialKind: string;
  vendorName: string | null;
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

  const allocateFailureReasonCode = async (
    orgId: string,
    materialKind?: string | null,
  ): Promise<string> => {
    let entityType: string;
    let prefix: string;

    if (!materialKind) {
      entityType = 'failure_reason:general';
      prefix = 'FR-GEN-';
    } else if (materialKind === 'component') {
      entityType = 'failure_reason:component';
      prefix = 'FR-C-';
    } else if (materialKind === 'pcb') {
      entityType = 'failure_reason:pcb';
      prefix = 'FR-P-';
    } else if (materialKind === 'solder_paste') {
      entityType = 'failure_reason:solder_paste';
      prefix = 'FR-S-';
    } else {
      entityType = `failure_reason:${materialKind}`;
      prefix = `FR-${materialKind.slice(0, 3).toUpperCase()}-`;
    }

    return allocateSequenceNumber(orgId, entityType, prefix, 2);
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
    allocateFailureReasonCode,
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

        // 5. Failure Reasons
        await tx.orm.insert(iqcFailureReasons).values(
          DEFAULT_FAILURE_REASONS.map((fr) => ({
            orgId,
            code: fr.code,
            reason: fr.reason,
            materialKind: fr.materialKind,
            severityClass: fr.severityClass,
            description: fr.description,
            photoRequired: fr.photoRequired,
            measurementRequired: fr.measurementRequired,
            affectedUnitRequired: fr.affectedUnitRequired,
            isActive: fr.isActive,
          })),
        );
        // 5b. Initial Number Sequences
        await tx.orm
          .insert(iqcNumberSequences)
          .values([
            {
              orgId,
              entityType: 'failure_reason:general',
              nextValue: DEFAULT_FAILURE_REASONS.filter((r) => !r.materialKind).length,
              prefix: 'FR-GEN-',
            },
            {
              orgId,
              entityType: 'failure_reason:component',
              nextValue: DEFAULT_FAILURE_REASONS.filter(
                (r) => r.materialKind === 'component',
              ).length,
              prefix: 'FR-C-',
            },
            {
              orgId,
              entityType: 'failure_reason:pcb',
              nextValue: DEFAULT_FAILURE_REASONS.filter((r) => r.materialKind === 'pcb')
                .length,
              prefix: 'FR-P-',
            },
            {
              orgId,
              entityType: 'failure_reason:solder_paste',
              nextValue: DEFAULT_FAILURE_REASONS.filter(
                (r) => r.materialKind === 'solder_paste',
              ).length,
              prefix: 'FR-S-',
            },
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

    // --- Failure Reasons ------------------------------------------------------

    listFailureReasons: async (
      orgId: string,
      filters?: {
        materialKind?: MaterialKind;
        severityClass?: string;
        isActive?: boolean;
        search?: string;
      },
    ): Promise<IqcFailureReasonRow[]> => {
      const conditions = [eq(iqcFailureReasons.orgId, orgId)];
      if (filters?.materialKind) {
        conditions.push(
          or(
            eq(iqcFailureReasons.materialKind, filters.materialKind),
            isNull(iqcFailureReasons.materialKind),
          )!,
        );
      }
      if (filters?.severityClass) {
        conditions.push(eq(iqcFailureReasons.severityClass, filters.severityClass));
      }
      if (filters?.isActive !== undefined) {
        conditions.push(eq(iqcFailureReasons.isActive, filters.isActive));
      }
      if (filters?.search) {
        const q = `%${filters.search}%`;
        conditions.push(
          or(ilike(iqcFailureReasons.code, q), ilike(iqcFailureReasons.reason, q))!,
        );
      }

      return db.orm
        .select()
        .from(iqcFailureReasons)
        .where(and(...conditions))
        .orderBy(desc(iqcFailureReasons.createdAt));
    },

    findFailureReasonById: async (
      orgId: string,
      id: string,
    ): Promise<IqcFailureReasonRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(iqcFailureReasons)
        .where(and(eq(iqcFailureReasons.orgId, orgId), eq(iqcFailureReasons.id, id)))
        .limit(1);

      return rows[0];
    },

    findFailureReasonByCode: async (
      orgId: string,
      code: string,
    ): Promise<IqcFailureReasonRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(iqcFailureReasons)
        .where(and(eq(iqcFailureReasons.orgId, orgId), eq(iqcFailureReasons.code, code)))
        .limit(1);

      return rows[0];
    },

    createFailureReason: async (
      orgId: string,
      values: {
        code?: string;
        reason: string;
        materialKind?: MaterialKind | null;
        severityClass: string;
        description?: string;
        photoRequired?: boolean;
        measurementRequired?: boolean;
        affectedUnitRequired?: boolean;
        isActive?: boolean;
      },
    ): Promise<IqcFailureReasonRow> => {
      const code =
        values.code ?? (await allocateFailureReasonCode(orgId, values.materialKind));
      const [row] = await db.orm
        .insert(iqcFailureReasons)
        .values({
          orgId,
          code,
          reason: values.reason,
          materialKind: values.materialKind ?? null,
          severityClass: values.severityClass,
          description: values.description ?? null,
          photoRequired: values.photoRequired ?? true,
          measurementRequired: values.measurementRequired ?? false,
          affectedUnitRequired: values.affectedUnitRequired ?? true,
          isActive: values.isActive ?? true,
        })
        .returning();

      return row;
    },

    updateFailureReason: async (
      orgId: string,
      id: string,
      values: {
        reason?: string;
        severityClass?: string;
        description?: string;
        photoRequired?: boolean;
        measurementRequired?: boolean;
        affectedUnitRequired?: boolean;
        isActive?: boolean;
      },
    ): Promise<IqcFailureReasonRow | undefined> => {
      const [row] = await db.orm
        .update(iqcFailureReasons)
        .set({
          ...(values.reason !== undefined ? { reason: values.reason } : {}),
          ...(values.severityClass !== undefined
            ? { severityClass: values.severityClass }
            : {}),
          ...(values.description !== undefined
            ? { description: values.description }
            : {}),
          ...(values.photoRequired !== undefined
            ? { photoRequired: values.photoRequired }
            : {}),
          ...(values.measurementRequired !== undefined
            ? { measurementRequired: values.measurementRequired }
            : {}),
          ...(values.affectedUnitRequired !== undefined
            ? { affectedUnitRequired: values.affectedUnitRequired }
            : {}),
          ...(values.isActive !== undefined ? { isActive: values.isActive } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(iqcFailureReasons.orgId, orgId), eq(iqcFailureReasons.id, id)))
        .returning();

      return row;
    },

    deleteFailureReason: async (orgId: string, id: string): Promise<boolean> => {
      const rows = await db.orm
        .delete(iqcFailureReasons)
        .where(and(eq(iqcFailureReasons.orgId, orgId), eq(iqcFailureReasons.id, id)))
        .returning({ id: iqcFailureReasons.id });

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

    allocateTaskNumber: async (orgId: string): Promise<string> => {
      const year = new Date().getFullYear();
      const prefix = `IQC-${year}-`;
      return allocateSequenceNumber(orgId, 'task', prefix, 5);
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
          lineNo: grnLines.lineNo,
          lotNumber: grnLines.lotNumber,
          manufacturingDate: grnLines.manufacturingDate,
          expiryDate: grnLines.expiryDate,
          packaging: grnLines.packaging,
          receivedQty: grnLines.receivedQty,
          acceptedQty: grnLines.acceptedQty,
          rejectedQty: grnLines.rejectedQty,
          mpn: sql<string>`coalesce(${inwardLines.mpn}, '')`,
          manufacturer: inwardLines.manufacturer,
          materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
          vendorName: inwards.vendorName,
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
        conditions.push(ilike(inwardLines.mpn, `%${opts.mpn}%`));
      }
      if (opts.search) {
        const searchPattern = `%${opts.search}%`;
        conditions.push(
          or(
            ilike(iqcTasks.taskNumber, searchPattern),
            ilike(inwardLines.mpn, searchPattern),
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
            manufacturingDate: grnLines.manufacturingDate,
            expiryDate: grnLines.expiryDate,
            packaging: grnLines.packaging,
            receivedQty: grnLines.receivedQty,
            acceptedQty: grnLines.acceptedQty,
            rejectedQty: grnLines.rejectedQty,
            mpn: sql<string>`coalesce(${inwardLines.mpn}, '')`,
            manufacturer: inwardLines.manufacturer,
            materialKind: sql<string>`coalesce(${inwardLines.materialKind}, 'component')`,
            vendorName: inwards.vendorName,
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

    postAcceptedStockToInventory: async (
      orgId: string,
      taskWithDetails: IqcTaskWithDetails,
      membershipId: string,
      txClient: DbClient = db,
    ): Promise<string | null> => {
      if (!taskWithDetails.mpn || taskWithDetails.passedQty <= 0) {
        return null;
      }

      const mpnKey = normalizeMpn(taskWithDetails.mpn);
      const packaging = taskWithDetails.packaging ?? 'bulk';

      const [existing] = await txClient.orm
        .select({ id: inventoryItems.id })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.orgId, orgId), eq(inventoryItems.mpnKey, mpnKey)))
        .limit(1);

      let item = existing;
      if (!item) {
        const internalPartNumber = await allocateInternalPartNumber(txClient, orgId);
        [item] = await txClient.orm
          .insert(inventoryItems)
          .values({
            orgId,
            mpnKey,
            mpn: taskWithDetails.mpn,
            manufacturer: taskWithDetails.manufacturer,
            internalPartNumber,
            internalPartNumberKey: internalPartNumber.trim().toLowerCase(),
            createdByMembershipId: membershipId,
          })
          .onConflictDoUpdate({
            target: [inventoryItems.orgId, inventoryItems.mpnKey],
            set: { updatedAt: new Date() },
          })
          .returning({ id: inventoryItems.id });
      }

      await txClient.orm
        .insert(inventoryItemPackagings)
        .values({
          inventoryItemId: item.id,
          orgId,
          packaging: packaging as any,
          stock: taskWithDetails.passedQty,
          currency: 'INR',
          priceBreaks: [{ qty: 1, unitPrice: 0 }],
        })
        .onConflictDoUpdate({
          target: [
            inventoryItemPackagings.inventoryItemId,
            inventoryItemPackagings.packaging,
          ],
          set: {
            stock: sql`${inventoryItemPackagings.stock} + ${taskWithDetails.passedQty}`,
            updatedAt: new Date(),
          },
        });

      await txClient.orm.insert(inventoryItemEvents).values({
        inventoryItemId: item.id,
        orgId,
        eventType: 'stock_received',
        createdByMembershipId: membershipId,
        details: {
          quantity: taskWithDetails.passedQty,
          packaging,
          iqcTaskId: taskWithDetails.id,
          taskNumber: taskWithDetails.taskNumber,
          grnId: taskWithDetails.grnId,
          grnNumber: taskWithDetails.grnNumber,
          grnLineId: taskWithDetails.grnLineId,
          lotNumber: taskWithDetails.lotNumber,
          source: 'iqc_release',
        },
      });

      return item.id;
    },

    findGrnLinesForTaskCreation: async (orgId: string, grnId: string) => {
      return db.orm
        .select({
          grnLineId: grnLines.id,
          lineNo: grnLines.lineNo,
          lotNumber: grnLines.lotNumber,
          packaging: grnLines.packaging,
          receivedQty: grnLines.receivedQty,
          acceptedQty: grnLines.acceptedQty,
          rejectedQty: grnLines.rejectedQty,
          mpn: inwardLines.mpn,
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

    executeReleaseTransaction: async (
      orgId: string,
      taskId: string,
      taskWithDetails: IqcTaskWithDetails,
      patch: {
        status: string;
        qualityHold: boolean;
        managerApprovedByMembershipId?: string | null;
        managerApprovedAt?: Date | null;
        managerNotes?: string | null;
      },
      membershipId: string,
    ): Promise<IqcTaskRow | null> => {
      return db.transaction(async (tx) => {
        const [updated] = await tx.orm
          .update(iqcTasks)
          .set({
            ...patch,
            updatedAt: new Date(),
          })
          .where(and(eq(iqcTasks.id, taskId), eq(iqcTasks.orgId, orgId)))
          .returning();

        const lotQty =
          taskWithDetails.acceptedQty !== null &&
          taskWithDetails.acceptedQty !== undefined
            ? taskWithDetails.acceptedQty
            : taskWithDetails.receivedQty;

        const releasedQty =
          taskWithDetails.inspectionMethod === '100_percent'
            ? taskWithDetails.passedQty
            : Math.max(0, lotQty - taskWithDetails.failedQty);

        if (releasedQty > 0 && taskWithDetails.mpn) {
          const mpnKey = normalizeMpn(taskWithDetails.mpn);
          const packaging = taskWithDetails.packaging ?? 'bulk';

          const [existing] = await tx.orm
            .select({ id: inventoryItems.id })
            .from(inventoryItems)
            .where(
              and(eq(inventoryItems.orgId, orgId), eq(inventoryItems.mpnKey, mpnKey)),
            )
            .limit(1);

          let item = existing;
          if (!item) {
            const internalPartNumber = await allocateInternalPartNumber(tx, orgId);
            [item] = await tx.orm
              .insert(inventoryItems)
              .values({
                orgId,
                mpnKey,
                mpn: taskWithDetails.mpn,
                manufacturer: taskWithDetails.manufacturer,
                internalPartNumber,
                internalPartNumberKey: internalPartNumber.trim().toLowerCase(),
                createdByMembershipId: membershipId,
              })
              .onConflictDoUpdate({
                target: [inventoryItems.orgId, inventoryItems.mpnKey],
                set: { updatedAt: new Date() },
              })
              .returning({ id: inventoryItems.id });
          }

          await tx.orm
            .insert(inventoryItemPackagings)
            .values({
              inventoryItemId: item.id,
              orgId,
              packaging: packaging as any,
              stock: releasedQty,
              currency: 'INR',
              priceBreaks: [{ qty: 1, unitPrice: 0 }],
            })
            .onConflictDoUpdate({
              target: [
                inventoryItemPackagings.inventoryItemId,
                inventoryItemPackagings.packaging,
              ],
              set: {
                stock: sql`${inventoryItemPackagings.stock} + ${releasedQty}`,
                updatedAt: new Date(),
              },
            });

          await tx.orm.insert(inventoryItemEvents).values({
            inventoryItemId: item.id,
            orgId,
            eventType: 'stock_received',
            createdByMembershipId: membershipId,
            details: {
              quantity: releasedQty,
              samplePassedQty: taskWithDetails.passedQty,
              sampleFailedQty: taskWithDetails.failedQty,
              packaging,
              iqcTaskId: taskWithDetails.id,
              taskNumber: taskWithDetails.taskNumber,
              grnId: taskWithDetails.grnId,
              grnNumber: taskWithDetails.grnNumber,
              grnLineId: taskWithDetails.grnLineId,
              lotNumber: taskWithDetails.lotNumber,
              manufacturingDate: taskWithDetails.manufacturingDate
                ? taskWithDetails.manufacturingDate.toISOString()
                : null,
              expiryDate: taskWithDetails.expiryDate
                ? taskWithDetails.expiryDate.toISOString()
                : null,
              source: 'iqc_release',
            },
          });
        }

        await tx.orm
          .update(grnLines)
          .set({
            acceptedQty: releasedQty,
            rejectedQty: (taskWithDetails.rejectedQty ?? 0) + taskWithDetails.failedQty,
            updatedAt: new Date(),
          })
          .where(
            and(eq(grnLines.id, taskWithDetails.grnLineId), eq(grnLines.orgId, orgId)),
          );

        return updated ?? null;
      });
    },
  };
};

export type IqcRepository = ReturnType<typeof createIqcRepository>;
