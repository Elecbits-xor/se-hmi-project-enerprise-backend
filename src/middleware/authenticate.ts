import type { RequestHandler } from 'express';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import createError from 'http-errors';
import { env } from '../config/env.js';
import { createIdentityRepository } from '../features/auth/identity.repository.js';

/**
 * Authentication middleware.
 *
 * Verifies the Cognito **access token** from the `Authorization: Bearer` header
 * against the user pool's public keys (signature, expiry, issuer, token use,
 * client id), then maps the token's `sub` to our `users` row and attaches the
 * caller as `req.auth`. Any failure is a 401 — we never reveal why.
 *
 * The verifier caches the pool's JWKS in memory and refreshes on rotation, so
 * verification is a local operation after the first fetch.
 */
const verifier = CognitoJwtVerifier.create({
  userPoolId: env.cognito.userPoolId,
  tokenUse: 'access',
  clientId: env.cognito.clientId,
});

export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw createError(401, 'Missing or malformed Authorization header');
  }
  const token = header.slice('Bearer '.length).trim();

  let payload;
  try {
    payload = await verifier.verify(token);
  } catch {
    throw createError(401, 'Invalid or expired token');
  }

  // The token is valid, but the caller must still exist in our system.
  const user = await createIdentityRepository(req.db).findUserByCognitoSub(payload.sub);
  if (!user || !user.isActive) {
    throw createError(401, 'User not found or inactive');
  }

  req.auth = {
    userId: user.id,
    cognitoSub: user.cognitoSub ?? payload.sub,
    email: user.email,
  };
  next();
};
