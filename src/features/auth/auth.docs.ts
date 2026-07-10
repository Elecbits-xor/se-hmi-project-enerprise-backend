import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import {
  authTokensSchema,
  confirmSchema,
  loginSchema,
  resendCodeSchema,
  signupResultSchema,
  signupSchema,
} from './auth.schema.js';

/**
 * OpenAPI registration for the auth routes. Schemas come straight from
 * auth.schema.ts, so the docs can't drift from validation or the response types.
 */
export const registerAuthDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/auth/signup',
    tags: ['Auth'],
    summary: 'Sign up and create an organization',
    request: { body: jsonBody(signupSchema) },
    responses: {
      201: jsonResponse('Created', signupResultSchema),
      400: errorResponse('Validation error, invalid org name, or password rejected'),
      409: errorResponse('Email or organization name already exists'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      502: errorResponse('Cognito did not return a user id'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/confirm',
    tags: ['Auth'],
    summary: 'Confirm signup with the emailed code',
    request: { body: jsonBody(confirmSchema) },
    responses: {
      204: { description: 'Confirmed' },
      400: errorResponse('Validation error, or invalid/expired code'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/resend-code',
    tags: ['Auth'],
    summary: 'Resend the signup confirmation code',
    request: { body: jsonBody(resendCodeSchema) },
    responses: {
      204: { description: 'Code resent (a no-op if the account does not exist)' },
      400: errorResponse('Validation error, or the account is already confirmed'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/login',
    tags: ['Auth'],
    summary: 'Log in for Cognito tokens',
    request: { body: jsonBody(loginSchema) },
    responses: {
      200: jsonResponse('Tokens', authTokensSchema),
      400: errorResponse('Validation error, or an extra auth step is required'),
      401: errorResponse('Incorrect email or password'),
      403: errorResponse('Email not confirmed'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/logout',
    tags: ['Auth'],
    summary: 'Global sign-out (revokes refresh tokens)',
    security: [{ bearerAuth: [] }],
    responses: {
      204: { description: 'Signed out' },
      401: errorResponse('Missing or malformed Authorization header'),
      default: errorResponse('Unexpected error'),
    },
  });
};
