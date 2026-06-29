import { createHmac } from 'node:crypto';
import {
  CognitoIdentityProviderClient,
  ConfirmSignUpCommand,
  InitiateAuthCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import createError from 'http-errors';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import type { AuthRepository } from './auth.repository.js';
import type { AuthTokens, SignupResult } from './auth.types.js';
import type { ConfirmInput, LoginInput, SignupInput } from './auth.schema.js';

// One Cognito client per process (stateless, reuses connections).
const cognito = new CognitoIdentityProviderClient({ region: env.cognito.region });

/**
 * SECRET_HASH = base64( HMAC-SHA256( username + clientId, clientSecret ) ).
 * Required on every call when the app client has a secret (confidential client);
 * omitted entirely for a public client.
 */
const secretHash = (username: string): string | undefined => {
  const secret = env.cognito.clientSecret;
  if (!secret) return undefined;
  return createHmac('sha256', secret)
    .update(username + env.cognito.clientId)
    .digest('base64');
};

/** Normalise an organization name into its unique slug (lowercase, hyphenated). */
const slugify = (name: string): string =>
  name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

/**
 * Translate Cognito SDK errors into safe HTTP errors. Login failures are
 * deliberately collapsed to one generic 401 so we never reveal whether an email
 * exists (no user enumeration). Anything unmapped becomes a 500 upstream.
 */
const mapCognitoError = (err: unknown): createError.HttpError | unknown => {
  const name = (err as { name?: string }).name;
  // Surface the raw Cognito reason (name + message) — the HTTP response hides it.
  logger.warn(
    { cognito: name, detail: (err as { message?: string }).message },
    'cognito request failed',
  );

  switch (name) {
    case 'UsernameExistsException':
      return createError(409, 'An account with this email already exists');
    case 'InvalidPasswordException':
      return createError(400, 'Password does not meet the requirements');
    case 'InvalidParameterException':
      return createError(400, 'Invalid request parameters');
    case 'CodeMismatchException':
      return createError(400, 'Invalid confirmation code');
    case 'ExpiredCodeException':
      return createError(400, 'Confirmation code has expired');
    case 'UserNotConfirmedException':
      return createError(403, 'Email address is not confirmed');
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return createError(401, 'Incorrect email or password');
    case 'TooManyRequestsException':
    case 'LimitExceededException':
      return createError(429, 'Too many attempts, please try again later');
    default:
      return err; // unknown -> 500 in the central handler, message not leaked
  }
};

/**
 * Auth business logic. Cognito is the identity provider; the injected repository
 * keeps our `users` row in sync. HTTP concerns stay in the controller.
 *
 * Factory function: pass dependencies in; the returned functions close over them.
 */
export const createAuthService = (deps: { repo: AuthRepository }) => {
  const { repo } = deps;

  /**
   * Register an email/password user in Cognito, create their organization, and
   * make them its owner — all mirrored into our DB. The org name must be unique.
   */
  const signup = async (input: SignupInput): Promise<SignupResult> => {
    const orgSlug = slugify(input.orgName);
    if (!orgSlug) {
      throw createError(400, 'Organization name must contain letters or numbers', {
        code: 'INVALID_ORG_NAME',
      });
    }

    // Reject a taken org name before creating the Cognito user, so a normal
    // "name already exists" never orphans a Cognito identity.
    const existingOrg = await repo.findOrgBySlug(orgSlug);
    if (existingOrg) {
      throw createError(409, 'An organization with this name already exists', {
        code: 'ORG_EXISTS',
      });
    }

    const hash = secretHash(input.email);
    // The pool requires given_name (and family_name); derive both from fullName.
    const parts = input.fullName.split(/\s+/);
    const givenName = parts[0];
    const familyName = parts.slice(1).join(' ') || givenName;

    let res;
    try {
      res = await cognito.send(
        new SignUpCommand({
          ClientId: env.cognito.clientId,
          Username: input.email,
          Password: input.password,
          ...(hash ? { SecretHash: hash } : {}),
          UserAttributes: [
            { Name: 'email', Value: input.email },
            { Name: 'name', Value: input.fullName },
            { Name: 'given_name', Value: givenName },
            { Name: 'family_name', Value: familyName },
          ],
        }),
      );
    } catch (err) {
      throw mapCognitoError(err);
    }

    const cognitoSub = res.UserSub;
    if (!cognitoSub) throw createError(502, 'Cognito did not return a user id');

    const { user, org, membership } = await repo.provisionSignup({
      email: input.email,
      cognitoSub,
      fullName: input.fullName,
      orgName: input.orgName,
      orgSlug,
    });

    return {
      userId: user.id,
      cognitoSub,
      email: user.email,
      orgId: org.id,
      role: membership.role,
      confirmed: res.UserConfirmed ?? false,
    };
  };

  /** Confirm the signup with the emailed code, then flag the email verified. */
  const confirm = async (input: ConfirmInput): Promise<void> => {
    const hash = secretHash(input.email);
    try {
      await cognito.send(
        new ConfirmSignUpCommand({
          ClientId: env.cognito.clientId,
          Username: input.email,
          ConfirmationCode: input.code,
          ...(hash ? { SecretHash: hash } : {}),
        }),
      );
    } catch (err) {
      throw mapCognitoError(err);
    }
    await repo.markEmailVerified(input.email);
  };

  /** Exchange email/password for Cognito tokens (USER_PASSWORD_AUTH). */
  const login = async (input: LoginInput): Promise<AuthTokens> => {
    const hash = secretHash(input.email);
    let res;
    try {
      res = await cognito.send(
        new InitiateAuthCommand({
          ClientId: env.cognito.clientId,
          AuthFlow: 'USER_PASSWORD_AUTH',
          AuthParameters: {
            USERNAME: input.email,
            PASSWORD: input.password,
            ...(hash ? { SECRET_HASH: hash } : {}),
          },
        }),
      );
    } catch (err) {
      throw mapCognitoError(err);
    }

    // A challenge (e.g. NEW_PASSWORD_REQUIRED, MFA) isn't handled in this phase.
    if (res.ChallengeName || !res.AuthenticationResult) {
      throw createError(400, 'Additional authentication step required');
    }

    const r = res.AuthenticationResult;
    return {
      accessToken: r.AccessToken ?? '',
      idToken: r.IdToken ?? '',
      refreshToken: r.RefreshToken,
      expiresIn: r.ExpiresIn ?? 0,
      tokenType: r.TokenType ?? 'Bearer',
    };
  };

  return { signup, confirm, login };
};

export type AuthService = ReturnType<typeof createAuthService>;
