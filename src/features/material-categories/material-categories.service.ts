import createError from 'http-errors';
import { toMaterialCategory } from './material-categories.dto.js';
import {
  materialCategoryConflictOf,
  type MaterialCategoriesRepository,
} from './material-categories.repository.js';
import type {
  CreateMaterialCategoryInput,
  ListMaterialCategoriesQuery,
  UpdateMaterialCategoryInput,
} from './material-categories.schema.js';
import type {
  MaterialCategory,
  MaterialCategoryList,
} from './material-categories.types.js';

/**
 * Business rules for material categories, as an org sees them.
 *
 * 1. **An org reads the shared defaults and its own, and edits only its own.** The shared list is
 *    the platform's (it is what distributor categories map to), so an org cannot rename or retire
 *    it — the fallback `Oth` included, which is why no separate rule protects it here.
 * 2. **Unique ignoring case**, for code and name: within the org (the database enforces it), and
 *    against the shared defaults (checked here — an org cannot add its own `Res`).
 * 3. **Nothing is deleted.** `status: 'disabled'` retires a category, which only stops new parts
 *    from choosing it; materials already filed under it keep reading.
 */
export const createMaterialCategoriesService = (deps: {
  repo: MaterialCategoriesRepository;
}) => {
  const { repo } = deps;

  const list = async (
    orgId: string,
    query: ListMaterialCategoriesQuery,
  ): Promise<MaterialCategoryList> => ({
    categories: (await repo.list(orgId, query)).map(toMaterialCategory),
  });

  const create = async (
    orgId: string,
    input: CreateMaterialCategoryInput,
    membershipId: string,
  ): Promise<MaterialCategory> => {
    const shared = await repo.findSharedClash(input.code, input.name);
    if (shared) {
      throw shared.code.toLowerCase() === input.code.toLowerCase()
        ? createError(409, 'A shared category already uses this code', {
            code: 'MATERIAL_CATEGORY_CODE_TAKEN',
          })
        : createError(409, 'A shared category already uses this name', {
            code: 'MATERIAL_CATEGORY_NAME_TAKEN',
          });
    }
    try {
      const row = await repo.create({
        orgId,
        code: input.code,
        name: input.name,
        itemType: input.itemType,
        description: input.description || null,
        createdByMembershipId: membershipId,
      });
      return toMaterialCategory(row);
    } catch (err) {
      throw conflictError(err) ?? err;
    }
  };

  /** Rename, describe, retire or restore. Code and item type never change (see the schema). */
  const update = async (
    orgId: string,
    id: string,
    input: UpdateMaterialCategoryInput,
  ): Promise<MaterialCategory> => {
    const current = await repo.findVisibleById(orgId, id);
    if (!current) throw notFound();
    if (current.orgId === null) {
      throw createError(403, 'Shared categories cannot be changed by an organisation', {
        code: 'MATERIAL_CATEGORY_SHARED_READ_ONLY',
      });
    }

    try {
      const row = await repo.update(orgId, id, {
        ...input,
        // Blank clears the help line rather than storing an empty one.
        ...(input.description !== undefined
          ? { description: input.description || null }
          : {}),
      });
      if (!row) throw notFound();
      return toMaterialCategory(row);
    } catch (err) {
      throw conflictError(err) ?? err;
    }
  };

  return { list, create, update };
};

const notFound = () =>
  createError(404, 'Material category not found', {
    code: 'MATERIAL_CATEGORY_NOT_FOUND',
  });

/** A unique-rule collision as the 409 naming the field, or undefined when it was something else. */
const conflictError = (err: unknown) => {
  const field = materialCategoryConflictOf(err);
  if (field === 'code') {
    return createError(409, 'A category with this code already exists', {
      code: 'MATERIAL_CATEGORY_CODE_TAKEN',
    });
  }
  if (field === 'name') {
    return createError(409, 'A category with this name already exists', {
      code: 'MATERIAL_CATEGORY_NAME_TAKEN',
    });
  }
  return undefined;
};

export type MaterialCategoriesService = ReturnType<
  typeof createMaterialCategoriesService
>;
