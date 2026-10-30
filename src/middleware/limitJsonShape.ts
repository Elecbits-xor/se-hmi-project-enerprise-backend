import type { RequestHandler } from 'express';
import createError from 'http-errors';

export type JsonShapeLimits = {
  /** Values in the body — every object, array, string, number, boolean and null. */
  maxNodes: number;
  /** Nesting, counting the body itself as level 1. */
  maxDepth: number;
};

/** Which limit `root` breaks first, or null. One walk that stops at the first value over a limit,
 *  so it never holds more than `maxNodes` values on its stack. */
const brokenLimit = (
  root: unknown,
  { maxNodes, maxDepth }: JsonShapeLimits,
): 'nodes' | 'depth' | null => {
  let counted = 1;
  const pending: { value: unknown; depth: number }[] = [{ value: root, depth: 1 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { value, depth } = next;
    if (typeof value !== 'object' || value === null) continue;
    const children = Array.isArray(value) ? value : Object.values(value);
    if (children.length === 0) continue;
    if (depth >= maxDepth) return 'depth';
    counted += children.length;
    if (counted > maxNodes) return 'nodes';
    for (const child of children) pending.push({ value: child, depth: depth + 1 });
  }
  return null;
};

/**
 * Refuses a parsed JSON body holding more values, or nested deeper, than `limits` allow (413
 * BODY_TOO_COMPLEX). Runs right after a route's own large-body parser, before validation.
 *
 * A byte limit alone does not bound what a body costs to validate: three megabytes of `[]` are a
 * million values, each of which a schema would then parse and report on. Counting them is one
 * cheap walk, so a body far beyond any real document of its kind never reaches the schema.
 */
export const limitJsonShape =
  (limits: JsonShapeLimits): RequestHandler =>
  (req, _res, next) => {
    const broken = brokenLimit(req.body, limits);
    if (broken === null) return next();
    next(
      createError(
        413,
        broken === 'nodes'
          ? `The body holds more than ${limits.maxNodes} values`
          : `The body nests deeper than ${limits.maxDepth} levels`,
        { code: 'BODY_TOO_COMPLEX' },
      ),
    );
  };
