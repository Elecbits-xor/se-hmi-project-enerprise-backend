import createError from 'http-errors';
import { normalizeUomCode, uomCodeOf } from './uom.code.js';
import { toUom, toUomCounts } from './uom.dto.js';
import { uomConflictOf } from './uom.repository.js';
import type { UomConflict, UomRepository } from './uom.repository.js';
import type { CreateUomInput, ListUomsQuery, UpdateUomInput } from './uom.schema.js';
import type { Uom, UomList } from './uom.types.js';

/**
 * Business logic for the UOM master — the closed set of units an org may count, weigh, measure or
 * bill anything in.
 *
 * Four rules shape this file:
 *
 * 1. **Every read and write is scoped to the caller's org.** The master is per-org, so another
 *    company's unit must be unreachable here, not merely unlisted.
 * 2. **The code is derived, never given.** `uomCodeOf(name)` produces it once, at creation, and
 *    nothing afterwards changes it — lines elsewhere will store that string.
 * 3. **Nothing is deleted.** `status: 'disabled'` is retirement, and it only stops NEW references:
 *    an invoice printed last March names a unit that has to keep resolving forever, so a disabled
 *    unit is still fetchable by code.
 * 4. **"Only if it exists here" is one function.** `resolveUsable` below is what orders, invoices,
 *    inward and inventory call before storing a unit on a line, so every flow rejects an unknown or
 *    retired unit identically instead of each inventing its own check.
 */
export const createUomService = (deps: { repo: UomRepository }) => {
  const { repo } = deps;

  /** One of the org's units, by code, whatever its status — history has to stay readable. */
  const get = async (orgId: string, code: string): Promise<Uom> => {
    const row = await repo.findByCode(orgId, normalizeUomCode(code));
    if (!row) {
      throw createError(404, 'Unit of measure not found', { code: 'UOM_NOT_FOUND' });
    }
    return toUom(row);
  };

  /**
   * A page of the org's master, plus a summary of it. The two are fetched in parallel because
   * neither depends on the other, and the summary answers a different question from the page: not
   * "what did you ask for" but "what is there to ask for" — so it ignores the status and category
   * filters on purpose (see repo.countsByGroup).
   */
  const list = async (orgId: string, query: ListUomsQuery): Promise<UomList> => {
    const { search, category, status, sort, limit, offset } = query;

    const [{ rows, total }, countRows] = await Promise.all([
      repo.list(orgId, { search, category, status, sort, limit, offset }),
      repo.countsByGroup(orgId, { search }),
    ]);

    return {
      uoms: rows.map(toUom),
      counts: toUomCounts(countRows),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Create a unit. The code comes from the name, so a caller who wants `uom-nos` names the unit
   * 'Nos' — there is no second field that could disagree with the first.
   */
  const create = async (
    input: CreateUomInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<Uom> => {
    const created = await withConflict(() =>
      repo.create({
        orgId: ctx.orgId,
        code: uomCodeOf(input.name),
        name: input.name,
        symbol: input.symbol,
        category: input.category,
        description: input.description,
        createdByMembershipId: ctx.membershipId,
      }),
    );

    // Re-read rather than shaping the INSERT's own row: the response reports the creator as
    // { id, name }, and a name exists only once membership -> user is joined, which a `returning()`
    // cannot do. One read keeps a single path building this response, so create and get cannot
    // drift into describing the same unit differently.
    return get(ctx.orgId, created.code);
  };

  /**
   * Edit a unit, including retiring it. The code is not editable and is not recomputed from a new
   * name: lines elsewhere store it, so it cannot move under them.
   */
  const update = async (
    orgId: string,
    code: string,
    input: UpdateUomInput,
  ): Promise<Uom> => {
    const normalized = normalizeUomCode(code);
    const row = await withConflict(() => repo.update(orgId, normalized, input));
    if (!row) {
      throw createError(404, 'Unit of measure not found', { code: 'UOM_NOT_FOUND' });
    }

    // Re-read for the joined creator name — same reason as create.
    return get(orgId, normalized);
  };

  /**
   * The gate every other feature calls before storing a unit on a line: the unit must be in THIS
   * org's master and still in service. Returns the unit, so the caller can snapshot its symbol
   * alongside the code — which is what keeps a printed document from changing when a unit is later
   * renamed.
   *
   * A retired unit is a 409 rather than a 404 on purpose: it exists, and saying so is what lets a
   * UI report "that unit has been withdrawn" instead of "no such unit".
   */
  const resolveUsable = async (orgId: string, code: string): Promise<Uom> => {
    const uom = await get(orgId, code);
    if (uom.status === 'disabled') {
      throw createError(409, 'That unit of measure has been disabled', {
        code: 'UOM_DISABLED',
      });
    }
    return uom;
  };

  return { get, list, create, update, resolveUsable };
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
 * Run a repository write, turning a uniqueness collision into a 409 that names WHICH identity
 * collided rather than one opaque conflict. Anything the mapper does not recognise is re-thrown
 * untouched — a genuine failure must not be dressed up as a 409.
 */
const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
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
