import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import createError from 'http-errors';
import { env } from '../config/env.js';

/**
 * Gate a route behind the platform **bootstrap secret** — the out-of-band provisioning door
 * for the very first platform (god-mode) account, which self-serve signup deliberately can't
 * create and which is deliberately NOT in the public API docs.
 *
 * The caller sends the secret as the `X-Bootstrap-Token` header; it's compared (constant-time)
 * against `PLATFORM_BOOTSTRAP_SECRET`. If no secret is configured the route is **disabled**
 * entirely — a missing secret can't silently leave the door open. Same opaque 403 for
 * unset / missing / wrong, so the route reveals nothing.
 */

/** Constant-time string equality — avoids leaking the secret's length/prefix via timing. */
const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

export const requireBootstrapSecret: RequestHandler = (req, _res, next) => {
  const expected = env.platform.bootstrapSecret;
  const provided = req.header('x-bootstrap-token');
  if (!expected || !provided || !safeEqual(provided, expected)) {
    throw createError(403, 'Forbidden');
  }
  next();
};
