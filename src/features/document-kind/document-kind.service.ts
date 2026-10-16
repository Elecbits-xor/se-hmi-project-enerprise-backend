import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { documentKindCodeOf, normalizeDocumentKindCode } from './document-kind.code.js';
import { toDocumentKind } from './document-kind.dto.js';
import { documentKindConflictOf } from './document-kind.repository.js';
import type {
  DocumentKindConflict,
  DocumentKindRepository,
} from './document-kind.repository.js';
import type {
  CreateDocumentKindInput,
  ListActiveDocumentKindsQuery,
  ListDocumentKindsQuery,
  UpdateDocumentKindInput,
} from './document-kind.schema.js';
import type { DocumentKind, DocumentKindList } from './document-kind.types.js';

/**
 * Business logic for the platform-wide document kinds.
 *
 * 1. **One list for everybody.** Organizations read the active kinds; only the platform writes.
 * 2. **The code is derived and frozen**, and the name with it: files are filtered by the code, so
 *    neither can move. A wrong kind is disabled and a right one added.
 * 3. **Nothing is deleted.** A file labelled years ago keeps its label, from its snapshot.
 * 4. **`resolveUsable`** is the gate for anything about to label a file.
 */
export const createDocumentKindService = (deps: { repo: DocumentKindRepository }) => {
  const { repo } = deps;

  /** What an organization sees: the active kinds. */
  const listActive = async (
    query: ListActiveDocumentKindsQuery,
  ): Promise<DocumentKindList> => {
    const { search, limit, offset } = query;
    const { rows, total } = await repo.list({ status: 'active', search, limit, offset });
    return {
      documentKinds: rows.map(toDocumentKind),
      pagination: { total, limit, offset },
    };
  };

  /** The platform's view: every kind, disabled included; `status` narrows it. */
  const list = async (query: ListDocumentKindsQuery): Promise<DocumentKindList> => {
    const { status, search, limit, offset } = query;
    const { rows, total } = await repo.list({ status, search, limit, offset });
    return {
      documentKinds: rows.map(toDocumentKind),
      pagination: { total, limit, offset },
    };
  };

  /** Add a kind (platform). The code is derived from the name and never changes afterwards. */
  const create = async (
    input: CreateDocumentKindInput,
    membershipId: string,
  ): Promise<DocumentKind> => {
    const row = await withConflict(() =>
      repo.create({
        code: documentKindCodeOf(input.name),
        name: input.name,
        description: input.description,
        createdByMembershipId: membershipId,
      }),
    );
    return toDocumentKind(row);
  };

  /** Correct the help line, or withdraw a kind (platform). The name and code are not editable —
   *  see the schema for why. */
  const update = async (
    code: string,
    input: UpdateDocumentKindInput,
  ): Promise<DocumentKind> => {
    const row = await withConflict(() =>
      repo.update(normalizeDocumentKindCode(code), input),
    );
    if (!row) {
      throw createError(404, 'Document kind not found', {
        code: 'DOCUMENT_KIND_NOT_FOUND',
      });
    }
    return toDocumentKind(row);
  };

  /**
   * The gate before a file is labelled with the kind an upload names, by id: it must exist and
   * still be in service. Both are a 400 rather than the PATCH's 404, because the id arrives in an
   * upload's body — the request is wrong, not the path. A malformed id is the same answer as an
   * unknown one. Withdrawn says so separately, so a screen can tell the user the kind was retired
   * rather than that it never existed.
   */
  const resolveUsable = async (id: string): Promise<DocumentKind> => {
    const row = isUuid(id) ? await repo.findById(id) : undefined;
    if (!row) {
      throw createError(400, 'Wrong document kind', { code: 'DOCUMENT_KIND_UNKNOWN' });
    }
    if (row.status === 'disabled') {
      throw createError(400, 'That document kind has been withdrawn', {
        code: 'DOCUMENT_KIND_DISABLED',
      });
    }
    return toDocumentKind(row);
  };

  /**
   * The kind behind a code the SERVER chose — a typed upload's own type, or the default for an
   * unlabelled document. Never throws: a missing or withdrawn kind leaves the file with its code
   * and no snapshot, rather than failing an upload the user did nothing wrong in.
   */
  const findActive = async (code: string): Promise<DocumentKind | undefined> => {
    const row = await repo.findByCode(normalizeDocumentKindCode(code));
    return row && row.status === 'active' ? toDocumentKind(row) : undefined;
  };

  return { listActive, list, create, update, resolveUsable, findActive };
};

/** What the caller is told for each uniqueness rule the database can reject a write on. */
const CONFLICT_RESPONSES: Record<
  DocumentKindConflict,
  { message: string; code: string }
> = {
  // The code is derived from the name, so both collisions mean the same thing to a caller: the
  // kind is already there.
  code: { message: 'That document kind already exists', code: 'DOCUMENT_KIND_EXISTS' },
  name: {
    message: 'That document kind name is already in use',
    code: 'DOCUMENT_KIND_EXISTS',
  },
};

/**
 * Turn a uniqueness collision into a 409 rather than a 500. Anything the mapper does not recognise
 * is re-thrown untouched — a genuine failure must not be dressed up as a conflict.
 */
const withConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    const conflict = documentKindConflictOf(err);
    if (!conflict) throw err;

    const { message, code } = CONFLICT_RESPONSES[conflict];
    throw createError(409, message, { code });
  }
};

export type DocumentKindService = ReturnType<typeof createDocumentKindService>;
