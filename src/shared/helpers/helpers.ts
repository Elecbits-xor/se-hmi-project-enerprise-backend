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
