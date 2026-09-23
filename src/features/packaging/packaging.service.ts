import createError from 'http-errors';
import {
  normalizePackagingCode,
  packagingCodeOf,
  packagingSymbolOf,
} from './packaging.code.js';
import { toPackaging } from './packaging.dto.js';
import { packagingConflictOf } from './packaging.repository.js';
import type { PackagingConflict, PackagingRepository } from './packaging.repository.js';
import type {
  CreatePackagingInput,
  ListActivePackagingsQuery,
  ListPackagingsQuery,
  UpdatePackagingInput,
} from './packaging.schema.js';
import type { Packaging, PackagingList } from './packaging.types.js';

/**
 * Business logic for the platform-wide packaging list — the closed set of physical forms material
 * arrives in.
 *
 * The same four rules as the UOM list, and one of its own:
 *
 * 1. **One list for everybody.** Organizations read it (active forms only); only the platform
 *    writes it. Which one a call is, is decided by the route it arrived through.
 * 2. **The code is derived, never given**, and frozen at creation — rows elsewhere will name it.
 * 3. **Nothing is deleted.** `status: 'disabled'` is retirement, and it only stops NEW references.
 * 4. **"Only if it exists and is in service" is one function** — `resolveUsable`, for the lines
 *    that will name a packaging.
 * 5. **A packaging is never a quantity.** It travels beside one: `10000 pcs on 2 reels`. Nothing
 *    here returns anything a quantity field may bind to, which is why this list is separate from
 *    the units rather than a category inside them.
 */
export const createPackagingService = (deps: { repo: PackagingRepository }) => {
  const { repo } = deps;

  /** One form by code, whatever its status. Internal: there is no detail endpoint, but the writes
   *  and `resolveUsable` need the row. */
  const get = async (code: string): Promise<Packaging> => {
    const row = await repo.findByCode(normalizePackagingCode(code));
    if (!row) {
      throw createError(404, 'Packaging not found', { code: 'PACKAGING_NOT_FOUND' });
    }
    return toPackaging(row);
  };

  /** What an organization picks from: active forms only. */
  const listActive = async (query: ListActivePackagingsQuery): Promise<PackagingList> => {
    const { search, sort, limit, offset } = query;
    const { rows, total } = await repo.list({
      search,
      status: 'active',
      sort,
      limit,
      offset,
    });
    return {
      packagings: rows.map(toPackaging),
      pagination: { total, limit, offset },
    };
  };

  /** The platform's view: every form by default, disabled included; `status` narrows it. */
  const list = async (query: ListPackagingsQuery): Promise<PackagingList> => {
    const { search, status, sort, limit, offset } = query;
    const { rows, total } = await repo.list({ search, status, sort, limit, offset });
    return {
      packagings: rows.map(toPackaging),
      pagination: { total, limit, offset },
    };
  };

  /**
   * Create a form (platform). The code comes from the name, and so does the symbol unless one is
   * sent: a packaging is printed as a word ('reel'), so there is usually nothing to invent.
   */
  const create = async (
    input: CreatePackagingInput,
    membershipId: string,
  ): Promise<Packaging> => {
    const row = await withPackagingConflict(() =>
      repo.create({
        code: packagingCodeOf(input.name),
        name: input.name,
        symbol: input.symbol ?? packagingSymbolOf(input.name),
        description: input.description,
        createdByMembershipId: membershipId,
      }),
    );
    return toPackaging(row);
  };

  /**
   * Edit a form (platform), including retiring and re-enabling it. A rename does NOT move the code
   * and does NOT re-derive the symbol: the symbol is printed on screens, and changing it silently
   * under a rename would alter documents' wording without anyone asking.
   */
  const update = async (
    code: string,
    input: UpdatePackagingInput,
  ): Promise<Packaging> => {
    const row = await withPackagingConflict(() =>
      repo.update(normalizePackagingCode(code), input),
    );
    if (!row) {
      throw createError(404, 'Packaging not found', { code: 'PACKAGING_NOT_FOUND' });
    }
    return toPackaging(row);
  };

  /**
   * The gate other features call before storing a packaging on a line: it must exist and still be
   * in service. A retired form is a 409 rather than a 404 on purpose — it exists, and saying so
   * lets a UI report "that packaging has been withdrawn" instead of "no such packaging".
   */
  const resolveUsable = async (code: string): Promise<Packaging> => {
    const packaging = await get(code);
    if (packaging.status === 'disabled') {
      throw createError(409, 'That packaging has been disabled', {
        code: 'PACKAGING_DISABLED',
      });
    }
    return packaging;
  };

  return { listActive, list, create, update, resolveUsable };
};

/** What the caller is told for each uniqueness rule the database can reject a write on. */
const CONFLICT_RESPONSES: Record<PackagingConflict, { message: string; code: string }> = {
  // The code is derived, so this collision is really about the NAME: two names that slug the same
  // ('Cut Tape' and 'Cut-tape'). The message has to say so, or the caller sees a complaint about a
  // field they never sent.
  code: {
    message:
      'A packaging with the same code already exists — the code comes from the name',
    code: 'PACKAGING_CODE_EXISTS',
  },
  name: {
    message: 'That packaging name is already in use',
    code: 'PACKAGING_NAME_EXISTS',
  },
  symbol: {
    message: 'That symbol is already in use',
    code: 'PACKAGING_SYMBOL_EXISTS',
  },
};

/**
 * Exported because approving a catalogue request creates a packaging too, and must answer the same
 * way.
 *
 * Run a write that may create or rename a form, turning a uniqueness collision into a 409 that
 * names WHICH identity collided rather than one opaque conflict. Anything the mapper does not
 * recognise is re-thrown untouched — a genuine failure must not be dressed up as a 409.
 */
export const withPackagingConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = packagingConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type PackagingService = ReturnType<typeof createPackagingService>;
