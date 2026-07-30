import type { Request } from 'express';
import createError from 'http-errors';

/**
 * Shared, dependency-free HTTP helpers usable by any feature's controllers.
 */

/**
 * Extract the raw Bearer access token from a request's Authorization header,
 * throwing 401 when it's missing or malformed. Used by routes that need the token
 * string itself (e.g. Cognito global sign-out and change-password).
 */
export const bearerToken = (req: Request): string => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw createError(401, 'Missing or malformed Authorization header');
  }
  return header.slice('Bearer '.length).trim();
};

/**
 * Canonical UUID format check, shared so controllers/middleware validating a path
 * id don't each re-declare the same regex (and can't drift apart).
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID_RE.test(value);

export const normalizeMpn = (mpn: string): string => mpn.trim().toLowerCase();

/**
 * Serialize an embedding for a `::vector` parameter. pgvector has no binding type
 * in `pg` — a vector travels as the text literal `'[a,b,c]'` and is cast in SQL —
 * so every caller that writes or queries one needs this same shape.
 */
export const toVectorLiteral = (values: number[]): string => `[${values.join(',')}]`;
