import type { ErrorRequestHandler, RequestHandler } from 'express';
import createError, { isHttpError } from 'http-errors';
import { logger } from '../config/logger.js';

/**
 * Centralised error handling.
 *
 * `notFound` runs after all routes and turns an unmatched path into a 404 that
 * flows through the same handler as everything else, so every error response
 * has one shape.
 *
 * `errorHandler` is the single place that converts a thrown error into an HTTP
 * response. It understands `http-errors` (anything with a `statusCode`/`status`
 * and an `expose` flag — including the body-parser's own 400/413 errors) and
 * treats everything else as an unexpected 500 whose message is never leaked.
 *
 * Response shape (stable contract for clients):
 *   { "error": { "message": string, "code": string }, "requestId": string }
 *
 * A 4xx built with a `details` property carries it through as `error.details`. Some
 * rejections are lists, not sentences — "these six sections are still missing" — and a
 * client that has to regex the message to act on one is a client that will get it wrong.
 * Additive: an error without `details` produces exactly the body it always did, and 5xx
 * never carries it, for the same reason its message is withheld.
 */

const FALLBACK_STATUS = 500;

export const notFound: RequestHandler = (req, _res, next) => {
  // Create an HTTP‑error with status 404 and pass it down the error‑handler chain
  next(createError(404, `Cannot ${req.method} ${req.path}`));
};

// Must keep all four args — Express identifies error handlers by arity.
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // Headers already flushed (e.g. error mid-stream): defer to Express to abort.
  if (res.headersSent) return next(err);

  const http = isHttpError(err);
  const statusCode = http ? err.statusCode : FALLBACK_STATUS;
  // 4xx messages are safe to surface; 5xx (and unknown errors) are not.
  const expose = http ? err.expose : false;
  const code = errorCode(err, http, statusCode);
  const message = expose && err instanceof Error ? err.message : statusText(statusCode);
  const details = expose ? (err as { details?: unknown }).details : undefined;

  // One structured log line with the full error (stack included). 5xx is an
  // `error`; client mistakes (4xx) are `warn` so they don't page anyone.
  const log = req.log ?? logger;
  const fields = { err, statusCode, code, reqId: req.id };
  if (statusCode >= 500) log.error(fields, 'request failed');
  else log.warn(fields, 'request rejected');

  res.status(statusCode).json({
    error: details === undefined ? { message, code } : { message, code, details },
    requestId: req.id,
  });
};

/**
 * Use an explicit string `code` only when the error was deliberately built as
 * an http-error — otherwise derive from status. This avoids leaking internal
 * codes (e.g. a `pg` error's `'23505'` or `'ECONNREFUSED'`) on a 500.
 */
function errorCode(err: unknown, http: boolean, statusCode: number): string {
  if (http && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return statusText(statusCode).toUpperCase().replace(/\s+/g, '_');
}

/*
 * The fallback text for an error we are not exposing.
 *
 * 500 stays deliberately blank-faced: an unhandled failure's message is our internals and says
 * nothing a caller can act on. The GATEWAY statuses are different — 502, 503 and 504 describe
 * something OUTSIDE this service, carry no detail of ours, and are the difference between "we
 * broke" and "the thing we depend on did". Collapsing them all to 500 is what made a payment
 * gateway refusing an amount read as an internal server error.
 */
const UPSTREAM_STATUSES = new Set([502, 503, 504]);

function statusText(statusCode: number): string {
  if (statusCode < 500 || UPSTREAM_STATUSES.has(statusCode)) {
    return createError(statusCode).message;
  }
  return 'Internal Server Error';
}
