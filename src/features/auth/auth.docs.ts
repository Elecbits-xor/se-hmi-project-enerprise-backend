import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import {
  authTokensSchema,
  changePasswordSchema,
  confirmSchema,
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  resendCodeSchema,
  resetPasswordSchema,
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
    path: '/customer/auth/signup',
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
    path: '/customer/auth/confirm',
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
    path: '/customer/auth/resend-code',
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
    path: '/customer/auth/forgot-password',
    tags: ['Auth'],
    summary: 'Start a password reset (emails a reset code)',
    request: { body: jsonBody(forgotPasswordSchema) },
    responses: {
      204: { description: 'Reset code sent (a no-op if the account does not exist)' },
      400: errorResponse('Validation error'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/auth/reset-password',
    tags: ['Auth'],
    summary: 'Complete a password reset with the emailed code',
    request: { body: jsonBody(resetPasswordSchema) },
    responses: {
      204: { description: 'Password reset' },
      400: errorResponse('Validation error, invalid/expired code, or weak password'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/auth/login',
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
    path: '/customer/auth/refresh',
    tags: ['Auth'],
    summary: 'Exchange a refresh token for new tokens',
    request: { body: jsonBody(refreshSchema) },
    responses: {
      200: jsonResponse('Tokens', authTokensSchema),
      400: errorResponse('Validation error'),
      401: errorResponse('Invalid or expired refresh token'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/auth/logout',
    tags: ['Auth'],
    summary: 'Global sign-out (revokes refresh tokens)',
    security: [{ bearerAuth: [] }],
    responses: {
      204: { description: 'Signed out' },
      401: errorResponse('Missing or malformed Authorization header'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/auth/change-password',
    tags: ['Auth'],
    summary: 'Change password (authenticated, with current password)',
    security: [{ bearerAuth: [] }],
    request: { body: jsonBody(changePasswordSchema) },
    responses: {
      204: { description: 'Password changed' },
      400: errorResponse(
        'Validation error, wrong current password, or weak new password',
      ),
      401: errorResponse('Missing, malformed, or invalid access token'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
