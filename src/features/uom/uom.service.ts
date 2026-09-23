import createError from 'http-errors';
import { normalizeUomCode, uomCodeOf } from './uom.code.js';
import { toUom, toUomCounts } from './uom.dto.js';
import { uomConflictOf } from './uom.repository.js';
import type { UomConflict, UomRepository } from './uom.repository.js';
import type {
  CreateUomInput,
  ListActiveUomsQuery,
  ListUomsQuery,
  UpdateUomInput,
} from './uom.schema.js';
import type { Uom, UomList } from './uom.types.js';

/**
 * Business logic for the platform-wide UOM list — the closed set of units anything may be counted,
 * weighed, measured or billed in.
 *
 * Four rules shape this file:
 *
 * 1. **One list for everybody.** Organizations read it (active units only); only the platform
 *    writes it. Which one a call is, is decided by the route it arrived through.
 * 2. **The code is derived, never given.** `uomCodeOf(name)` produces it once, at creation, and
 *    nothing afterwards changes it — nor the category, which every recorded quantity depends on.
 * 3. **Nothing is deleted.** `status: 'disabled'` is retirement, and it only stops NEW references.
 * 4. **"Only if it exists and is in service" is one function.** `resolveUsable` below is what
 *    quotes, orders and receipts call before storing a unit on a line, so every flow rejects an
 *    unknown or retired unit identically instead of each inventing its own check.
 */
export const createUomService = (deps: { repo: UomRepository }) => {
  const { repo } = deps;

  /** One unit by code, whatever its status. Internal: there is no detail endpoint, but the writes
   *  and `resolveUsable` need the row. */
  const get = async (code: string): Promise<Uom> => {
    const row = await repo.findByCode(normalizeUomCode(code));
    if (!row) {
      throw createError(404, 'Unit of measure not found', { code: 'UOM_NOT_FOUND' });
    }
    return toUom(row);
  };

  /**
   * The neutral list — what an organization picks from. ALWAYS active units only, rows and counts
   * alike: a disabled unit is not pickable, and an organization has no use for how many exist.
   */
  const listActive = async (query: ListActiveUomsQuery): Promise<UomList> => {
    const { search, category, sort, limit, offset } = query;

    const [{ rows, total }, countRows] = await Promise.all([
      repo.list({ search, category, status: 'active', sort, limit, offset }),
      repo.countsByGroup({ search, status: 'active' }),
    ]);

    return {
      uoms: rows.map(toUom),
      counts: toUomCounts(countRows),
      pagination: { total, limit, offset },
    };
  };

  /**
   * The platform list — EVERY unit by default, disabled included; `status` narrows it only when
   * staff ask. The counts ignore the status and category filters on purpose (see
   * repo.countsByGroup): they label those very filters, so they keep showing what there is.
   */
  const list = async (query: ListUomsQuery): Promise<UomList> => {
    const { search, category, status, sort, limit, offset } = query;

    const [{ rows, total }, countRows] = await Promise.all([
      repo.list({ search, category, status, sort, limit, offset }),
      repo.countsByGroup({ search }),
    ]);

    return {
      uoms: rows.map(toUom),
      counts: toUomCounts(countRows),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Create a unit (platform). The code comes from the name, so a caller who wants `uom-nos` names
   * the unit 'Nos' — there is no second field that could disagree with the first.
   */
  const create = async (input: CreateUomInput, membershipId: string): Promise<Uom> => {
    const row = await withUomConflict(() =>
      repo.create({
        code: uomCodeOf(input.name),
        name: input.name,
        symbol: input.symbol,
        category: input.category,
        description: input.description,
        createdByMembershipId: membershipId,
      }),
    );
    return toUom(row);
  };

  /**
   * Edit a unit (platform), including retiring and re-enabling it. The code is not editable and is
   * not recomputed from a new name: it cannot move under the rows that name it.
   */
  const update = async (code: string, input: UpdateUomInput): Promise<Uom> => {
    const row = await withUomConflict(() => repo.update(normalizeUomCode(code), input));
    if (!row) {
      throw createError(404, 'Unit of measure not found', { code: 'UOM_NOT_FOUND' });
    }
    return toUom(row);
  };

  /**
   * The gate every other feature calls before storing a unit on a line: the unit must exist and
   * still be in service. Returns the unit, so the caller has its id and symbol in hand.
   *
   * A retired unit is a 409 rather than a 404 on purpose: it exists, and saying so is what lets a
   * UI report "that unit has been withdrawn" instead of "no such unit".
   */
  const resolveUsable = async (code: string): Promise<Uom> => {
    const uom = await get(code);
    if (uom.status === 'disabled') {
      throw createError(409, 'That unit of measure has been disabled', {
        code: 'UOM_DISABLED',
      });
    }
    return uom;
  };

  return { listActive, list, create, update, resolveUsable };
};

/** What the caller is told for each uniqueness rule the database can reject a write on. */
const CONFLICT_RESPONSES: Record<UomConflict, { message: string; code: string }> = {
  // The code is derived, so this collision is really about the NAME: two names that slug the same
  // ('Nos.' after 'Nos'). The message has to say so, or the caller sees a complaint about a field
  // they never sent.
  code: {
    message: 'A unit with the same code already exists — the code comes from the name',
    code: 'UOM_CODE_EXISTS',
  },
  name: { message: 'That unit name is already in use', code: 'UOM_NAME_EXISTS' },
  symbol: { message: 'That symbol is already in use', code: 'UOM_SYMBOL_EXISTS' },
};

/**
 * Run a write that may create or rename a unit, turning a uniqueness collision into a 409 that
 * names WHICH identity collided rather than one opaque conflict. Anything the mapper does not
 * recognise is re-thrown untouched — a genuine failure must not be dressed up as a 409. Exported
 * because approving a catalogue request creates a unit too, and must answer the same way.
 */
export const withUomConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = uomConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type UomService = ReturnType<typeof createUomService>;
