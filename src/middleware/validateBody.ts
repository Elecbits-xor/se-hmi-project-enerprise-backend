import type { RequestHandler } from 'express';
import createError from 'http-errors';
import type { ZodType } from 'zod';

/**
 * Body-validation middleware.
 *
 * Parses `req.body` against a Zod schema, replaces it with the parsed (coerced
 * and normalised) value, and forwards a 400 to the central errorHandler when
 * validation fails. Register it before the controller on a route:
 *
 *   router.post('/signup', validateBody(signupSchema), controller.signup);.
 *
 * `maxIssues` is for a body that is a whole document (an assembly SOP): one that is malformed
 * can fail in hundreds of places, which a sentence cannot carry. With it, the message names at
 * most that many problems and `error.details` lists them as `{ issues: [{ path, message }],
 * total }`, for a client to show as a list. Without it, the 400 is exactly what it always was.
 */
export function validateBody<T>(
  schema: ZodType<T>,
  options: { maxIssues?: number } = {},
): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const issues = result.error.issues.map((i) => ({
        path: i.path.join('.') || 'body',
        message: i.message,
      }));
      const shown =
        options.maxIssues === undefined ? issues : issues.slice(0, options.maxIssues);
      const more =
        shown.length < issues.length ? ` (and ${issues.length - shown.length} more)` : '';
      const message = shown.map((i) => `${i.path}: ${i.message}`).join('; ') + more;
      return next(
        options.maxIssues === undefined
          ? createError(400, message || 'Invalid request body')
          : createError(400, message || 'Invalid request body', {
              details: { issues: shown, total: issues.length },
            }),
      );
    }
    req.body = result.data;
    next();
  };
}
