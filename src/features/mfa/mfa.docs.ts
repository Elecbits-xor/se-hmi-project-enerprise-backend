import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { authTokensSchema } from '../auth/auth.schema.js';
import {
  mfaChallengeSchema,
  mfaSetupSchema,
  mfaStatusSchema,
  mfaVerifySchema,
} from './mfa.schema.js';

/**
 * OpenAPI registration for the TOTP MFA routes. Portal-neutral: MFA is self-scoped
 * (a user acts only on their own account), so it binds no portal and mounts once on
 * the neutral tree — hence `/mfa/...` paths and a single portal-neutral tag rather
 * than a per-portal loop.
 */
export const registerMfaDocs = (registry: OpenAPIRegistry): void => {
  const tags = ['MFA (portal-neutral)'];
  const path = (route: string) => `/mfa/${route}`;

  registry.registerPath({
    method: 'post',
    path: path('setup'),
    tags,
    summary: 'Begin TOTP enrolment — get the secret/QR to scan',
    description:
      'Associates a fresh authenticator secret and returns it raw and as an ' +
      '`otpauth://` URI. MFA is not active until a code is confirmed via /verify.',
    security: [{ bearerAuth: [] }],
    responses: {
      200: jsonResponse('The secret to scan', mfaSetupSchema),
      401: errorResponse('Missing, malformed, or invalid access token'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: path('verify'),
    tags,
    summary: 'Confirm a code and enable TOTP MFA',
    security: [{ bearerAuth: [] }],
    request: { body: jsonBody(mfaVerifySchema) },
    responses: {
      200: jsonResponse('MFA enabled', mfaStatusSchema),
      400: errorResponse('Validation error, or the code was rejected'),
      401: errorResponse('Missing, malformed, or invalid access token'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: path('disable'),
    tags,
    summary: 'Turn TOTP MFA off',
    security: [{ bearerAuth: [] }],
    responses: {
      200: jsonResponse('MFA disabled', mfaStatusSchema),
      401: errorResponse('Missing, malformed, or invalid access token'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: path('challenge'),
    tags,
    summary: 'Complete a login stalled on the MFA challenge',
    description:
      'Public (pre-token): exchanges the `session` from an `{ mfaRequired: true }` ' +
      'login response plus the current authenticator code for tokens.',
    request: { body: jsonBody(mfaChallengeSchema) },
    responses: {
      200: jsonResponse('Tokens', authTokensSchema),
      400: errorResponse('Validation error, or the code was rejected'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
