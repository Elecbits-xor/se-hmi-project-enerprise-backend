import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { SIGN_IN_PORTALS, type SignInPortal } from '../../shared/constants/constants.js';
import {
  authTokensSchema,
  changePasswordSchema,
  confirmSchema,
  emailLookupResultSchema,
  emailLookupSchema,
  forgotPasswordSchema,
  loginResultSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  resendCodeSchema,
  resetPasswordSchema,
  signupResultSchema,
  signupSchema,
} from './auth.schema.js';

/**
 * Portals whose auth tree carries self-service onboarding, mirroring which router
 * each composition root mounts: `authRoutes` here, `authPlatformRoutes` on
 * platform. Platform is absent on purpose — `signup` reads its portal from
 * `portalOf(req)`, so offering it there would make the staff face mintable by
 * anyone who can reach the prefix (see auth.platform.routes.ts).
 */
const SELF_SERVE_PORTALS: readonly SignInPortal[] = ['customer', 'vendor'];

/**
 * The routes every portal carries: they act on an identity that already exists,
 * so they're safe on the platform tree too.
 */
const registerSessionPaths = (registry: OpenAPIRegistry, portal: SignInPortal): void => {
  const tags = [`Auth (${portal})`];
  const path = (route: string) => `/${portal}/auth/${route}`;

  registry.registerPath({
    method: 'post',
    path: path('resend-code'),
    tags,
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
    path: path('forgot-password'),
    tags,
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
    path: path('reset-password'),
    tags,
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
    path: path('login'),
    tags,
    summary: 'Log in for Cognito tokens',
    description:
      'Returns tokens, or — when the account has TOTP MFA enabled — an ' +
      '`{ mfaRequired: true, session, email }` challenge to complete at ' +
      '`/mfa/challenge` with a one-time code.',
    request: { body: jsonBody(loginSchema) },
    responses: {
      200: jsonResponse('Tokens, or the MFA challenge to complete', loginResultSchema),
      400: errorResponse('Validation error, or an extra auth step is required'),
      401: errorResponse('Incorrect email or password'),
      403: errorResponse('Email not confirmed, or no account on this portal'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: path('refresh'),
    tags,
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
    path: path('logout'),
    tags,
    summary: 'Sign out this session (revokes its refresh token)',
    request: { body: jsonBody(logoutSchema) },
    responses: {
      204: { description: 'Signed out' },
      400: errorResponse('Validation error'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: path('change-password'),
    tags,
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

/** The routes that bring a new account into being — self-serve portals only. */
const registerOnboardingPaths = (
  registry: OpenAPIRegistry,
  portal: SignInPortal,
): void => {
  const tags = [`Auth (${portal})`];
  const path = (route: string) => `/${portal}/auth/${route}`;

  registry.registerPath({
    method: 'post',
    path: path('signup'),
    tags,
    summary: `Sign up and create a ${portal} organization`,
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
    path: path('confirm'),
    tags,
    summary: 'Confirm signup with the emailed code',
    request: { body: jsonBody(confirmSchema) },
    responses: {
      204: { description: 'Confirmed' },
      400: errorResponse('Validation error, or invalid/expired code'),
      429: errorResponse('Too many attempts (Cognito throttled)'),
      default: errorResponse('Unexpected error'),
    },
  });
};

/**
 * The one auth path that belongs to no portal — it's how a client decides which
 * portal to use, so it's registered once, not per front door (see
 * auth.lookup.routes.ts).
 */
const registerLookupPaths = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/auth/email-lookup',
    tags: ['Auth (portal-neutral)'],
    summary: 'List the portals and organizations an email can sign in through',
    description:
      'Answers the pre-login "which front door?" question, so it takes no token ' +
      'and sits above the portal trees. `portalTypes` has at most one entry per ' +
      'portal however many organizations the email belongs to. `organizations` ' +
      'lists every org the email owns or was added to, each with the portals it ' +
      'holds there and its role on each (`owner` for the owned face). An unknown ' +
      'email returns empty lists, not a 404.',
    request: { body: jsonBody(emailLookupSchema) },
    responses: {
      200: jsonResponse(
        'Portals and organizations held by this email',
        emailLookupResultSchema,
      ),
      400: errorResponse('Validation error'),
      default: errorResponse('Unexpected error'),
    },
  });
};

/**
 * OpenAPI registration for the auth routes. Schemas come straight from
 * auth.schema.ts, so the docs can't drift from validation or the response types.
 *
 * Paths are generated by iterating SIGN_IN_PORTALS — the doors, not the membership faces, so
 * the admin tree is documented alongside the other three — rather than written out per
 * portal, so a new front door is documented the moment it exists and none can go
 * live undocumented. Each portal gets its own tag: they're separate endpoints that
 * happen to share an implementation, and a client of one has no use for the others.
 */
export const registerAuthDocs = (registry: OpenAPIRegistry): void => {
  registerLookupPaths(registry);
  for (const portal of SIGN_IN_PORTALS) {
    registerSessionPaths(registry, portal);
    if (SELF_SERVE_PORTALS.includes(portal)) registerOnboardingPaths(registry, portal);
  }
};
