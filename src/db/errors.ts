/**
 * Reading the errors the database throws back.
 *
 * Part of the same seam as `client.ts`: Drizzle does not rethrow the driver's error, it
 * wraps it in a `DrizzleQueryError` and hangs the original off `cause` — so the `code` and
 * `constraint` a repository wants to branch on are NOT on the error it catches. Reading
 * them directly finds `undefined`, the branch silently never fires, and a conflict the
 * caller should see as a 409 leaves as a 500.
 *
 * Repositories ask their question through here instead, so that wrapping is known in one
 * place. Swap the ORM and this file is rewritten next to `client.ts`; nothing above moves.
 */

/** Postgres `unique_violation` — a write collided with a unique index. */
export const UNIQUE_VIOLATION = '23505';

/**
 * Postgres `check_violation` — a write broke a CHECK constraint.
 *
 * Worth branching on for the rules a request schema cannot decide on its own: an update that
 * sends one half of a pair is valid against what it sent and invalid against the value
 * already in the row, and only the database sees both at once. Without this the caller's
 * mistake leaves as a 500.
 */
export const CHECK_VIOLATION = '23514';

/** How a Postgres error identifies itself, once unwrapped. Both fields are optional
 *  because what was thrown is only believed to be a driver error after `code` is found. */
export type PgErrorInfo = {
  code: string;
  constraint?: string;
};

/** Wrapping is one deep today. The bound is what keeps the walk from following a cyclic
 *  `cause` chain forever rather than a claim about how deep it nests. */
const MAX_CAUSE_DEPTH = 5;

/**
 * The driver error behind whatever was thrown, or undefined if there isn't one.
 *
 * Walks `cause` because the wrapping is an implementation detail that has changed before
 * and can nest again — a transaction that re-wraps, a future adapter. The first link
 * carrying a string `code` is the driver's, since none of the wrappers define one.
 */
export const pgErrorOf = (err: unknown): PgErrorInfo | undefined => {
  let current: unknown = err;

  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;

    const { code, constraint, cause } = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string') {
      return {
        code,
        constraint: typeof constraint === 'string' ? constraint : undefined,
      };
    }

    current = cause;
  }

  return undefined;
};
