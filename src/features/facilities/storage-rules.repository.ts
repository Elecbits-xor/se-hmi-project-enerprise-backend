import { and, asc, eq, gt, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  aisles,
  bins,
  materialCategories,
  materials,
  racks,
  shelves,
  stockPositions,
  storageCategoryRuleItems,
  storageCategoryRules,
  warehouses,
  zones,
} from '../../db/schema/index.js';
import type {
  MaterialItemType,
  StorageRuleLevel,
  StorageRuleMode,
} from '../../shared/constants/constants.js';
import {
  parentOf,
  type StorageNode,
  type StorageNodeRef,
} from './storage-rules.resolve.js';

/**
 * Storage category rules data access — the only place `storage_category_rules` and its items are
 * queried. Every read is scoped by `org_id`; the categories a rule may name (shared or the org's
 * own) are joined from `material_categories`, which has no org on its shared rows.
 */

/** The rule column for each level: one table, one nullable target column per level. */
const RULE_TARGET = {
  zone: storageCategoryRules.zoneId,
  aisle: storageCategoryRules.aisleId,
  rack: storageCategoryRules.rackId,
  shelf: storageCategoryRules.shelfId,
  bin: storageCategoryRules.binId,
} as const;

/** A rule row with its categories flattened in: one row per (rule, category), or one with none. */
export type StoredRuleRow = {
  ruleId: string;
  zoneId: string | null;
  aisleId: string | null;
  rackId: string | null;
  shelfId: string | null;
  binId: string | null;
  mode: StorageRuleMode;
  categoryId: string | null;
  categoryCode: string | null;
  categoryName: string | null;
  categoryStatus: string | null;
};

/** A target that exists in the org, with the building it is in. */
export type ResolvedTarget = StorageNodeRef & { warehouseId: string };

/** Bin purposes stock is never put away into: arrival, quality hold and scrap bins. */
const NOT_FOR_PUTAWAY = ['receiving', 'quality_hold', 'scrap'] as const;

/** A pile of stock in a bin, with what it is: the input to "what would no longer fit". */
export type StoredPart = {
  binId: string;
  binCode: string;
  materialId: string;
  materialCode: string;
  name: string;
  itemType: MaterialItemType;
  specs: unknown;
};

export const createStorageRulesRepository = (db: DbClient) => ({
  findWarehouse: async (
    orgId: string,
    id: string,
  ): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.id, id), eq(warehouses.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Every location in a warehouse, at all five levels, with its parent. Retired ones included:
   * stock may still sit in a retired bin, and the tree shows them.
   */
  listWarehouseNodes: async (
    orgId: string,
    warehouseId: string,
  ): Promise<StorageNode[]> => {
    const inWarehouse = <
      T extends
        | typeof zones
        | typeof aisles
        | typeof racks
        | typeof shelves
        | typeof bins,
    >(
      table: T,
    ) => and(eq(table.orgId, orgId), eq(table.warehouseId, warehouseId));

    const [zoneRows, aisleRows, rackRows, shelfRows, binRows] = await Promise.all([
      db.orm
        .select({ id: zones.id, code: zones.zoneCode, name: zones.name })
        .from(zones)
        .where(inWarehouse(zones)),
      db.orm
        .select({
          id: aisles.id,
          code: aisles.aisleCode,
          name: aisles.name,
          zoneId: aisles.zoneId,
        })
        .from(aisles)
        .where(inWarehouse(aisles)),
      db.orm
        .select({
          id: racks.id,
          code: racks.rackCode,
          name: racks.name,
          aisleId: racks.aisleId,
          zoneId: racks.zoneId,
        })
        .from(racks)
        .where(inWarehouse(racks)),
      db.orm
        .select({
          id: shelves.id,
          code: shelves.shelfCode,
          name: shelves.name,
          rackId: shelves.rackId,
          aisleId: shelves.aisleId,
          zoneId: shelves.zoneId,
        })
        .from(shelves)
        .where(inWarehouse(shelves)),
      db.orm
        .select({
          id: bins.id,
          code: bins.binCode,
          name: bins.name,
          shelfId: bins.shelfId,
          rackId: bins.rackId,
          aisleId: bins.aisleId,
          zoneId: bins.zoneId,
        })
        .from(bins)
        .where(inWarehouse(bins))
        .orderBy(asc(bins.binCode)),
    ]);

    const node = (
      level: StorageRuleLevel,
      row: { id: string; code: string; name: string } & Parameters<typeof parentOf>[1],
    ): StorageNode => ({
      level,
      id: row.id,
      code: row.code,
      name: row.name,
      parent: parentOf(level, row),
    });
    return [
      ...zoneRows.map((row) => node('zone', row)),
      ...aisleRows.map((row) => node('aisle', row)),
      ...rackRows.map((row) => node('rack', row)),
      ...shelfRows.map((row) => node('shelf', row)),
      ...binRows.map((row) => node('bin', row)),
    ];
  },

  /** The rules stored in a warehouse, one row per category (an `any` rule comes with none). */
  listRules: async (orgId: string, warehouseId: string): Promise<StoredRuleRow[]> =>
    db.orm
      .select({
        ruleId: storageCategoryRules.id,
        zoneId: storageCategoryRules.zoneId,
        aisleId: storageCategoryRules.aisleId,
        rackId: storageCategoryRules.rackId,
        shelfId: storageCategoryRules.shelfId,
        binId: storageCategoryRules.binId,
        mode: storageCategoryRules.mode,
        categoryId: materialCategories.id,
        categoryCode: materialCategories.code,
        categoryName: materialCategories.name,
        categoryStatus: materialCategories.status,
      })
      .from(storageCategoryRules)
      .leftJoin(
        storageCategoryRuleItems,
        eq(storageCategoryRuleItems.ruleId, storageCategoryRules.id),
      )
      .leftJoin(
        materialCategories,
        eq(materialCategories.id, storageCategoryRuleItems.categoryId),
      )
      .where(
        and(
          eq(storageCategoryRules.orgId, orgId),
          eq(storageCategoryRules.warehouseId, warehouseId),
        ),
      )
      .orderBy(asc(materialCategories.name)),

  /** The targets that exist in this org, each with its warehouse. A missing one is left out. */
  findTargets: async (
    orgId: string,
    targets: StorageNodeRef[],
  ): Promise<ResolvedTarget[]> => {
    const idsAt = (level: StorageRuleLevel) =>
      targets.filter((target) => target.level === level).map((target) => target.id);
    const lookups: Array<Promise<ResolvedTarget[]>> = [];
    const add = (
      level: StorageRuleLevel,
      table: typeof zones | typeof aisles | typeof racks | typeof shelves | typeof bins,
    ) => {
      const ids = idsAt(level);
      if (ids.length === 0) return;
      lookups.push(
        db.orm
          .select({ id: table.id, warehouseId: table.warehouseId })
          .from(table)
          .where(and(eq(table.orgId, orgId), inArray(table.id, ids)))
          .then((rows) => rows.map((row) => ({ level, ...row }))),
      );
    };
    add('zone', zones);
    add('aisle', aisles);
    add('rack', racks);
    add('shelf', shelves);
    add('bin', bins);
    return (await Promise.all(lookups)).flat();
  },

  /** Categories by id that this org may name: the shared ones and its own. */
  findVisibleCategories: async (
    orgId: string,
    ids: string[],
  ): Promise<Array<{ id: string; code: string; name: string; status: string }>> => {
    if (ids.length === 0) return [];
    return db.orm
      .select({
        id: materialCategories.id,
        code: materialCategories.code,
        name: materialCategories.name,
        status: materialCategories.status,
      })
      .from(materialCategories)
      .where(
        and(
          inArray(materialCategories.id, ids),
          or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId)),
        ),
      );
  },

  /**
   * Set the rule on each target: the old one is removed, and unless `mode` is null (back to the
   * level above) the new one is written with its categories. Runs in the caller's transaction,
   * so a batch of locations changes together or not at all.
   */
  replaceRules: async (
    orgId: string,
    targets: ResolvedTarget[],
    rule: { mode: StorageRuleMode; categoryIds: string[] } | null,
    membershipId: string,
  ): Promise<void> => {
    for (const level of Object.keys(RULE_TARGET) as StorageRuleLevel[]) {
      const ids = targets
        .filter((target) => target.level === level)
        .map((target) => target.id);
      if (ids.length === 0) continue;
      await db.orm
        .delete(storageCategoryRules)
        .where(
          and(eq(storageCategoryRules.orgId, orgId), inArray(RULE_TARGET[level], ids)),
        );
    }
    if (!rule) return;

    const inserted = await db.orm
      .insert(storageCategoryRules)
      .values(
        targets.map((target) => ({
          orgId,
          warehouseId: target.warehouseId,
          zoneId: target.level === 'zone' ? target.id : null,
          aisleId: target.level === 'aisle' ? target.id : null,
          rackId: target.level === 'rack' ? target.id : null,
          shelfId: target.level === 'shelf' ? target.id : null,
          binId: target.level === 'bin' ? target.id : null,
          mode: rule.mode,
          updatedByMembershipId: membershipId,
        })),
      )
      .returning({ id: storageCategoryRules.id });
    const items = inserted.flatMap((row) =>
      rule.categoryIds.map((categoryId) => ({ ruleId: row.id, categoryId })),
    );
    if (items.length > 0) await db.orm.insert(storageCategoryRuleItems).values(items);
  },

  /** The org's part, with what its category is read from. */
  findMaterial: async (
    orgId: string,
    materialId: string,
  ): Promise<
    | {
        id: string;
        materialCode: string;
        name: string;
        itemType: MaterialItemType;
        specs: unknown;
      }
    | undefined
  > => {
    const rows = await db.orm
      .select({
        id: materials.id,
        materialCode: materials.materialCode,
        name: materials.name,
        itemType: materials.itemType,
        specs: materials.specs,
      })
      .from(materials)
      .where(and(eq(materials.id, materialId), eq(materials.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A category's name by its code, among those the org can see; for saying which one a rule takes. */
  findCategoryName: async (orgId: string, code: string): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ name: materialCategories.name })
      .from(materialCategories)
      .where(
        and(
          sql`lower(${materialCategories.code}) = ${code.toLowerCase()}`,
          or(isNull(materialCategories.orgId), eq(materialCategories.orgId, orgId)),
        ),
      )
      .limit(1);
    return rows[0]?.name;
  },

  /**
   * The bins of a warehouse stock may be put away into: active, and not an arrival, quality-hold
   * or scrap bin. A bin with no purpose is ordinary storage.
   */
  listPutawayBins: async (
    orgId: string,
    warehouseId: string,
  ): Promise<
    Array<{ id: string; code: string; name: string; allowsMixedItems: boolean }>
  > =>
    db.orm
      .select({
        id: bins.id,
        code: bins.binCode,
        name: bins.name,
        allowsMixedItems: bins.allowsMixedItems,
      })
      .from(bins)
      .where(
        and(
          eq(bins.orgId, orgId),
          eq(bins.warehouseId, warehouseId),
          eq(bins.status, 'active'),
          or(isNull(bins.purpose), notInArray(bins.purpose, [...NOT_FOR_PUTAWAY])),
        ),
      )
      .orderBy(asc(bins.binCode)),

  /** One bin, with its warehouse and whether it takes stock put away. */
  findBin: async (
    orgId: string,
    binId: string,
  ): Promise<{ id: string; code: string; warehouseId: string } | undefined> => {
    const rows = await db.orm
      .select({ id: bins.id, code: bins.binCode, warehouseId: bins.warehouseId })
      .from(bins)
      .where(and(eq(bins.id, binId), eq(bins.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * What each bin of a warehouse holds now, as far as a putaway cares: units of this part, and how
   * many other parts. Aggregated in SQL: a warehouse holds far more positions than bins.
   */
  listBinHoldings: async (
    orgId: string,
    warehouseId: string,
    materialId: string,
  ): Promise<Array<{ binId: string; thisPart: number; otherParts: number }>> =>
    db.orm
      .select({
        binId: stockPositions.binId,
        thisPart: sql<number>`coalesce(sum(${stockPositions.quantity}) filter (where ${stockPositions.materialId} = ${materialId}), 0)::int`,
        otherParts: sql<number>`count(distinct ${stockPositions.materialId}) filter (where ${stockPositions.materialId} <> ${materialId})::int`,
      })
      .from(stockPositions)
      .where(
        and(
          eq(stockPositions.orgId, orgId),
          eq(stockPositions.warehouseId, warehouseId),
          gt(stockPositions.quantity, 0),
        ),
      )
      .groupBy(stockPositions.binId),

  /** What is physically in these bins now: positions holding something, with the part. */
  listStoredParts: async (orgId: string, binIds: string[]): Promise<StoredPart[]> => {
    if (binIds.length === 0) return [];
    return db.orm
      .selectDistinct({
        binId: bins.id,
        binCode: bins.binCode,
        materialId: materials.id,
        materialCode: materials.materialCode,
        name: materials.name,
        itemType: materials.itemType,
        specs: materials.specs,
      })
      .from(stockPositions)
      .innerJoin(bins, eq(bins.id, stockPositions.binId))
      .innerJoin(materials, eq(materials.id, stockPositions.materialId))
      .where(
        and(
          eq(stockPositions.orgId, orgId),
          inArray(stockPositions.binId, binIds),
          gt(stockPositions.quantity, 0),
        ),
      )
      .orderBy(asc(bins.binCode), asc(materials.materialCode));
  },
});

export type StorageRulesRepository = ReturnType<typeof createStorageRulesRepository>;
