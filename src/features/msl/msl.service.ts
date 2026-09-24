import createError from 'http-errors';
import { mslCodeOf, normalizeMslCode } from './msl.code.js';
import { toMslLevel } from './msl.dto.js';
import { mslLevelConflictOf } from './msl.repository.js';
import type { MslLevelConflict, MslRepository } from './msl.repository.js';
import type {
  CreateMslLevelInput,
  ListActiveMslLevelsQuery,
  ListMslLevelsQuery,
  UpdateMslLevelInput,
} from './msl.schema.js';
import type { MslLevel, MslLevelList } from './msl.types.js';

/**
 * Business logic for the platform-wide MSL list.
 *
 * 1. **One list for everybody.** Organizations read the active levels; only the platform writes.
 * 2. **The code is derived and frozen**, and the name with it: components resolve through the code,
 *    so neither can move. A wrong level is disabled and a right one added.
 * 3. **Nothing is deleted.** A component classified years ago has to keep resolving.
 * 4. **`resolveUsable`** is the gate for anything about to store a level.
 */
export const createMslService = (deps: { repo: MslRepository }) => {
  const { repo } = deps;

  /** One level by code, whatever its status. Internal: there is no detail endpoint, but the writes
   *  and `resolveUsable` need the row. */
  const get = async (code: string): Promise<MslLevel> => {
    const row = await repo.findByCode(normalizeMslCode(code));
    if (!row) {
      throw createError(404, 'Moisture sensitivity level not found', {
        code: 'MSL_LEVEL_NOT_FOUND',
      });
    }
    return toMslLevel(row);
  };

  /** What an organization sees: the active levels. */
  const listActive = async (query: ListActiveMslLevelsQuery): Promise<MslLevelList> => {
    const { limit, offset } = query;
    const { rows, total } = await repo.list({ status: 'active', limit, offset });
    return { mslLevels: rows.map(toMslLevel), pagination: { total, limit, offset } };
  };

  /** The platform's view: every level, disabled included; `status` narrows it. */
  const list = async (query: ListMslLevelsQuery): Promise<MslLevelList> => {
    const { status, limit, offset } = query;
    const { rows, total } = await repo.list({ status, limit, offset });
    return { mslLevels: rows.map(toMslLevel), pagination: { total, limit, offset } };
  };

  /**
   * Add a level (platform). Rare by design: the standard defines the set and the seed carries it,
   * so this exists for the day J-STD-020 gains one — not as a place to correct a typo, which is
   * what `update` is for.
   */
  const create = async (
    input: CreateMslLevelInput,
    membershipId: string,
  ): Promise<MslLevel> => {
    const row = await withConflict(() =>
      repo.create({
        code: mslCodeOf(input.name),
        name: input.name,
        floorLife: input.floorLife,
        description: input.description,
        createdByMembershipId: membershipId,
      }),
    );
    return toMslLevel(row);
  };

  /**
   * Correct the wording, or withdraw a level (platform). The name and code are not editable —
   * see the schema for why.
   */
  const update = async (code: string, input: UpdateMslLevelInput): Promise<MslLevel> => {
    const row = await withConflict(() => repo.update(normalizeMslCode(code), input));
    if (!row) {
      throw createError(404, 'Moisture sensitivity level not found', {
        code: 'MSL_LEVEL_NOT_FOUND',
      });
    }
    return toMslLevel(row);
  };

  /**
   * The gate before anything stores a level: it must exist and still be in service. A withdrawn
   * level is a 409 rather than a 404 — it exists, and saying so lets a screen report "that level
   * has been withdrawn" instead of "no such level".
   */
  const resolveUsable = async (code: string): Promise<MslLevel> => {
    const level = await get(code);
    if (level.status === 'disabled') {
      throw createError(409, 'That moisture sensitivity level has been withdrawn', {
        code: 'MSL_LEVEL_DISABLED',
      });
    }
    return level;
  };

  return { listActive, list, create, update, resolveUsable };
};

/** What the caller is told for each uniqueness rule the database can reject a write on. */
const CONFLICT_RESPONSES: Record<MslLevelConflict, { message: string; code: string }> = {
  // The code is derived from the name, so both collisions mean the same thing to a caller: the
  // level is already there.
  code: {
    message: 'That level already exists',
    code: 'MSL_LEVEL_EXISTS',
  },
  name: { message: 'That level name is already in use', code: 'MSL_LEVEL_EXISTS' },
};

/**
 * Turn a uniqueness collision into a 409 rather than a 500. Anything the mapper does not recognise
 * is re-thrown untouched — a genuine failure must not be dressed up as a conflict.
 */
const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = mslLevelConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type MslService = ReturnType<typeof createMslService>;
