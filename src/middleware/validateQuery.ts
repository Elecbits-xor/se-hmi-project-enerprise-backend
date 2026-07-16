import type { RequestHandler } from 'express';
import createError from 'http-errors';
import type { ZodType } from 'zod';

/**
 * Query-validation middleware — the query-string counterpart of validateBody.
 *
 * Parses `req.query` against a Zod schema and stashes the parsed (coerced,
 * defaulted) value on `res.locals.query` for the controller to read. Unlike
 * validateBody we do NOT write back to `req.query`: it's a read-only getter in
 * Express, so assigning to it throws. Forwards a 400 to the central errorHandler
 * on failure. Register it before the controller:
 *
 *   router.get('/x', validateQuery(xQuerySchema), controller.x);
 *   // in the controller: const q: XQuery = res.locals.query;
 */
export function validateQuery<T>(schema: ZodType<T>): RequestHandler {
  return (req, res, next) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      const message = result.error.issues
        .map((i) => `${i.path.join('.') || 'query'}: ${i.message}`)
        .join('; ');
      return next(createError(400, message || 'Invalid query parameters'));
    }
    res.locals.query = result.data;
    next();
  };
}
