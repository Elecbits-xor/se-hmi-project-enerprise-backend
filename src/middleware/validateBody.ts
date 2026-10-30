import type { RequestHandler } from 'express';
import createError from 'http-errors';
import type { ZodType } from 'zod';

// What a 400 with `maxIssues` may echo back. An issue's path and message carry the client's own
// input (an unknown key, a bad value), so each is clipped, and the message names only as many
// issues as fit: a megabyte-long key must not become a megabyte-long response and log line.
const MAX_ISSUE_TEXT = 200;
const MAX_MESSAGE = 2_000;

const clip = (text: string): string =>
  text.length > MAX_ISSUE_TEXT ? `${text.slice(0, MAX_ISSUE_TEXT - 1)}…` : text;

/**
 * The first `maxIssues` issues as `{ path, message }`, and a message naming as many of them as fit
 * — reading only those, however many the parse produced.
 */
const summarise = (
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  maxIssues: number,
) => {
  const listed: { path: string; message: string }[] = [];
  for (const issue of issues) {
    if (listed.length === maxIssues) break;
    const path = clip(issue.path.map((key) => clip(String(key))).join('.')) || 'body';
    listed.push({ path, message: clip(issue.message) });
  }
  let message = '';
  let named = 0;
  for (const issue of listed) {
    const part = `${issue.path}: ${issue.message}`;
    if (named > 0 && message.length + part.length + 2 > MAX_MESSAGE) break;
    message = named > 0 ? `${message}; ${part}` : part;
    named += 1;
  }
  const more = issues.length - named;
  return {
    message:
      (message || 'Invalid request body') + (more > 0 ? ` (and ${more} more)` : ''),
    details: { issues: listed, total: issues.length },
  };
};

/**
 * Body-validation middleware.
 *
 * Parses `req.body` against a Zod schema, replaces it with the parsed (coerced
 * and normalised) value, and forwards a 400 to the central errorHandler when
 * validation fails. Register it before the controller on a route:
 *
 *   router.post('/signup', validateBody(signupSchema), controller.signup);.
 *
 * `maxIssues` is for a body that is a whole document (a costing sheet, an assembly SOP): one that
 * is malformed can fail in many places, which a sentence cannot carry. With it, `error.details`
 * lists the first `maxIssues` problems as `{ issues: [{ path, message }], total }` for a client to
 * show as a list, the message names as many as fit in ~2,000 characters and how many more there
 * are, and each path and message is clipped to 200 characters. Without it, the 400 is exactly
 * what it always was.
 */
export function validateBody<T>(
  schema: ZodType<T>,
  options: { maxIssues?: number } = {},
): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      if (options.maxIssues !== undefined) {
        const { message, details } = summarise(result.error.issues, options.maxIssues);
        return next(createError(400, message, { details }));
      }
      const message = result.error.issues
        .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
        .join('; ');
      return next(createError(400, message || 'Invalid request body'));
    }
    req.body = result.data;
    next();
  };
}
