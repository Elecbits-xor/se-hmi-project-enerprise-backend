import { createHmac } from 'node:crypto';
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  AdminUpdateUserAttributesCommand,
  AssociateSoftwareTokenCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  ForgotPasswordCommand,
  GetUserCommand,
  InitiateAuthCommand,
  ResendConfirmationCodeCommand,
  RespondToAuthChallengeCommand,
  RevokeTokenCommand,
  SetUserMFAPreferenceCommand,
  SignUpCommand,
  VerifySoftwareTokenCommand,
  type AuthenticationResultType,
} from '@aws-sdk/client-cognito-identity-provider';
import createError from 'http-errors';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * Thin wrapper around AWS Cognito. Both the auth feature (signup that creates an
 * org) and the invitations feature (signup that joins an org) go through here so
 * the client, SECRET_HASH handling, and error mapping live in one place.
 */

// One client per process (stateless, reuses connections).
const cognito = new CognitoIdentityProviderClient({ region: env.cognito.region });

/**
 * SECRET_HASH = base64(HMAC-SHA256(username + clientId, clientSecret)).
 * Required on every call for a confidential app client; omitted for a public one.
 */
const secretHash = (username: string): string | undefined => {
  const secret = env.cognito.clientSecret;
  if (!secret) return undefined;
  return createHmac('sha256', secret)
    .update(username + env.cognito.clientId)
    .digest('base64');
};

/** Split a display name into Cognito's required given/family names. */
const splitName = (name: string): { given: string; family: string } => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const given = parts[0] ?? name;
  return { given, family: parts.slice(1).join(' ') || given };
};

/**
 * Register a user in Cognito. `fullName` is optional — the pool mandates
 * given_name, so we fall back to the email's local part when it's absent.
 * Returns the Cognito `sub`.
 */
export const cognitoSignUp = async (input: {
  email: string;
  password: string;
  fullName?: string;
}): Promise<string> => {
  const display = input.fullName?.trim() || input.email.split('@')[0];
  const { given, family } = splitName(display);
  const hash = secretHash(input.email);

  try {
    const res = await cognito.send(
      new SignUpCommand({
        ClientId: env.cognito.clientId,
        Username: input.email,
        Password: input.password,
        ...(hash ? { SecretHash: hash } : {}),
        UserAttributes: [
          { Name: 'email', Value: input.email },
          { Name: 'name', Value: display },
          { Name: 'given_name', Value: given },
          { Name: 'family_name', Value: family },
        ],
      }),
    );
    if (!res.UserSub) throw createError(502, 'Cognito did not return a user id');
    return res.UserSub;
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * ADMIN create a ready-to-login user — for seeds/back-office, NOT self-serve signup. Unlike
 * `cognitoSignUp`, this needs the pool's admin creds (`userPoolId`) and produces a user that can
 * log in immediately: no invite email (`MessageAction: SUPPRESS`), `email_verified` set, and a
 * PERMANENT password (so Cognito doesn't force a reset). Idempotent — if the user already exists,
 * it fetches the existing `sub` and resets the password to the given value. Returns the `sub`.
 */
export const cognitoAdminCreateConfirmedUser = async (input: {
  email: string;
  password: string;
  fullName?: string;
}): Promise<string> => {
  const display = input.fullName?.trim() || input.email.split('@')[0];
  const { given, family } = splitName(display);

  let sub: string | undefined;
  try {
    const res = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: env.cognito.userPoolId,
        Username: input.email,
        MessageAction: 'SUPPRESS', // no invite email — this is a seed
        UserAttributes: [
          { Name: 'email', Value: input.email },
          { Name: 'email_verified', Value: 'true' },
          { Name: 'name', Value: display },
          { Name: 'given_name', Value: given },
          { Name: 'family_name', Value: family },
        ],
      }),
    );
    sub = res.User?.Attributes?.find((a) => a.Name === 'sub')?.Value;
  } catch (err) {
    // Re-runnable: an existing user isn't an error, just look up its sub.
    if ((err as { name?: string }).name !== 'UsernameExistsException') {
      throw mapCognitoError(err);
    }
    const existing = await cognito.send(
      new AdminGetUserCommand({
        UserPoolId: env.cognito.userPoolId,
        Username: input.email,
      }),
    );
    sub = existing.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  }
  if (!sub) throw createError(502, 'Cognito did not return a user sub');

  // Set (or reset) a permanent password so the seeded account has a known, ready login.
  await cognito.send(
    new AdminSetUserPasswordCommand({
      UserPoolId: env.cognito.userPoolId,
      Username: input.email,
      Password: input.password,
      Permanent: true,
    }),
  );
  return sub;
};

/**
 * ADMIN delete a user from the pool. Its purpose is a COMPENSATING action: when a signup
 * created the Cognito identity but our DB provisioning then failed, the email would otherwise be
 * orphaned — unable to log in (no `users` row) AND unable to re-sign-up (Cognito reports the
 * account exists). Deleting the just-created identity lets the user simply try again. A
 * user that's already gone is treated as success (idempotent).
 */
export const cognitoAdminDeleteUser = async (email: string): Promise<void> => {
  try {
    await cognito.send(
      new AdminDeleteUserCommand({
        UserPoolId: env.cognito.userPoolId,
        Username: email,
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'UserNotFoundException') return;
    throw mapCognitoError(err);
  }
};

/** Confirm a signup with the emailed verification code. */
export const cognitoConfirmSignUp = async (
  email: string,
  code: string,
): Promise<void> => {
  const hash = secretHash(email);
  try {
    await cognito.send(
      new ConfirmSignUpCommand({
        ClientId: env.cognito.clientId,
        Username: email,
        ConfirmationCode: code,
        ...(hash ? { SecretHash: hash } : {}),
      }),
    );
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Resend the signup confirmation code to an unconfirmed user's email. This route
 * is public, so we never reveal whether an account exists: a missing user is a
 * silent success (prevents email enumeration). Cognito throttles abuse itself
 * (LimitExceeded/TooManyRequests -> 429).
 */
export const cognitoResendConfirmationCode = async (email: string): Promise<void> => {
  const hash = secretHash(email);
  try {
    await cognito.send(
      new ResendConfirmationCodeCommand({
        ClientId: env.cognito.clientId,
        Username: email,
        ...(hash ? { SecretHash: hash } : {}),
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'UserNotFoundException') return;
    throw mapCognitoError(err);
  }
};

/**
 * Start a password reset: Cognito emails a reset code to the user. Public, so a
 * missing user is a silent success (no email enumeration); Cognito throttles abuse.
 */
export const cognitoForgotPassword = async (email: string): Promise<void> => {
  const hash = secretHash(email);
  try {
    await cognito.send(
      new ForgotPasswordCommand({
        ClientId: env.cognito.clientId,
        Username: email,
        ...(hash ? { SecretHash: hash } : {}),
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'UserNotFoundException') return;
    throw mapCognitoError(err);
  }
};

/** Complete a password reset with the emailed code and a new password. */
export const cognitoConfirmForgotPassword = async (input: {
  email: string;
  code: string;
  newPassword: string;
}): Promise<void> => {
  const hash = secretHash(input.email);
  try {
    await cognito.send(
      new ConfirmForgotPasswordCommand({
        ClientId: env.cognito.clientId,
        Username: input.email,
        ConfirmationCode: input.code,
        Password: input.newPassword,
        ...(hash ? { SecretHash: hash } : {}),
      }),
    );
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Result of a password login: either tokens, or — when the user has TOTP MFA
 * enabled — the challenge handle Cognito hands back so the caller can finish the
 * sign-in with a one-time code (`cognitoRespondToTotpChallenge`). Modelled as a
 * discriminated union so a caller can't read tokens off an unfinished login.
 */
export type CognitoLoginResult =
  | { status: 'authenticated'; tokens: AuthenticationResultType }
  | { status: 'mfaRequired'; session: string };

/** Exchange email/password for tokens (USER_PASSWORD_AUTH). */
export const cognitoLogin = async (
  email: string,
  password: string,
): Promise<CognitoLoginResult> => {
  const hash = secretHash(email);
  let res;
  try {
    res = await cognito.send(
      new InitiateAuthCommand({
        ClientId: env.cognito.clientId,
        AuthFlow: 'USER_PASSWORD_AUTH',
        AuthParameters: {
          USERNAME: email,
          PASSWORD: password,
          ...(hash ? { SECRET_HASH: hash } : {}),
        },
      }),
    );
  } catch (err) {
    throw mapCognitoError(err);
  }

  // TOTP MFA: not a failure, a second step. Surface the opaque Session so the
  // caller can complete the login with a code; the password was already accepted.
  if (res.ChallengeName === 'SOFTWARE_TOKEN_MFA') {
    if (!res.Session) throw createError(502, 'Cognito omitted the MFA challenge session');
    return { status: 'mfaRequired', session: res.Session };
  }
  // Any other challenge (NEW_PASSWORD_REQUIRED, …) isn't handled in this phase.
  if (res.ChallengeName || !res.AuthenticationResult) {
    throw createError(400, 'Additional authentication step required');
  }
  return { status: 'authenticated', tokens: res.AuthenticationResult };
};

/**
 * Complete a login stalled on the TOTP MFA challenge: exchange the `session` from
 * `cognitoLogin` plus the authenticator's current 6-digit code for tokens. A wrong
 * or stale code surfaces as CodeMismatch/ExpiredCode -> 400 via the mapper.
 *
 * Uses SECRET_HASH like the other flows and sends USERNAME (the email) so a
 * confidential app client's hash validates — RespondToAuthChallenge, unlike
 * refresh, does carry the username.
 */
export const cognitoRespondToTotpChallenge = async (input: {
  email: string;
  session: string;
  code: string;
}): Promise<AuthenticationResultType> => {
  const hash = secretHash(input.email);
  let res;
  try {
    res = await cognito.send(
      new RespondToAuthChallengeCommand({
        ClientId: env.cognito.clientId,
        ChallengeName: 'SOFTWARE_TOKEN_MFA',
        Session: input.session,
        ChallengeResponses: {
          USERNAME: input.email,
          SOFTWARE_TOKEN_MFA_CODE: input.code,
          ...(hash ? { SECRET_HASH: hash } : {}),
        },
      }),
    );
  } catch (err) {
    // Unlike a wrong code (CodeMismatch -> 400), NotAuthorized here means the login
    // `session` itself expired or was already used — the password step must be
    // redone. Give that its own message instead of the generic login 401, which
    // would misleadingly read as "Incorrect email or password".
    if ((err as { name?: string }).name === 'NotAuthorizedException') {
      throw createError(401, 'Your login session has expired — please sign in again', {
        code: 'MFA_SESSION_EXPIRED',
      });
    }
    throw mapCognitoError(err);
  }
  // A fresh challenge instead of a result means the code was rejected without an
  // SDK error (Cognito re-issues the same challenge); treat it as a bad code.
  if (!res.AuthenticationResult) throw createError(400, 'Invalid authenticator code');
  return res.AuthenticationResult;
};

/**
 * Begin TOTP enrolment: associate a software-token authenticator with the caller
 * and return the shared SECRET the user scans into their authenticator app. This
 * only *registers* the secret — it isn't active until a generated code is verified
 * with `cognitoVerifySoftwareToken` and the preference is turned on.
 */
export const cognitoAssociateSoftwareToken = async (
  accessToken: string,
): Promise<string> => {
  try {
    const res = await cognito.send(
      new AssociateSoftwareTokenCommand({ AccessToken: accessToken }),
    );
    if (!res.SecretCode) throw createError(502, 'Cognito did not return a TOTP secret');
    return res.SecretCode;
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Verify a code from the just-associated authenticator, proving the user scanned
 * the secret correctly. Cognito returns a Status rather than throwing on a bad
 * code, so a non-SUCCESS status maps to a clear 400.
 */
export const cognitoVerifySoftwareToken = async (
  accessToken: string,
  code: string,
): Promise<void> => {
  try {
    const res = await cognito.send(
      new VerifySoftwareTokenCommand({ AccessToken: accessToken, UserCode: code }),
    );
    if (res.Status !== 'SUCCESS') throw createError(400, 'Invalid authenticator code');
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Turn TOTP MFA on or off for the caller. Enabling also makes it the preferred
 * factor so Cognito issues the SOFTWARE_TOKEN_MFA challenge at the next login;
 * disabling clears the preference. Enrolment (associate + verify) must precede
 * enabling, or Cognito rejects it.
 */
export const cognitoSetTotpMfaEnabled = async (
  accessToken: string,
  enabled: boolean,
): Promise<void> => {
  try {
    await cognito.send(
      new SetUserMFAPreferenceCommand({
        AccessToken: accessToken,
        SoftwareTokenMfaSettings: { Enabled: enabled, PreferredMfa: enabled },
      }),
    );
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Exchange a refresh token for a fresh access/ID token (REFRESH_TOKEN_AUTH).
 * Cognito reuses the same refresh token (it isn't re-issued here), so the client
 * keeps the one it has. An expired/revoked token maps to a clear 401.
 *
 * A confidential app client needs a SECRET_HASH here too, so the caller passes the
 * user's Cognito `sub`. It must be the sub, not the email: our pool signs users in
 * by email *alias*, so the pool's real username is the sub. The other flows get
 * away with hashing the email because they send it as USERNAME and Cognito checks
 * the hash against that value — REFRESH_TOKEN_AUTH takes no USERNAME, so it checks
 * against the actual username instead.
 */
export const cognitoRefresh = async (
  refreshToken: string,
  cognitoSub: string,
): Promise<AuthenticationResultType> => {
  const hash = secretHash(cognitoSub);
  let res;
  try {
    res = await cognito.send(
      new InitiateAuthCommand({
        ClientId: env.cognito.clientId,
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        AuthParameters: {
          REFRESH_TOKEN: refreshToken,
          ...(hash ? { SECRET_HASH: hash } : {}),
        },
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'NotAuthorizedException') {
      // The reason stays server-side (the client gets one opaque 401), but without it an
      // expired token, a revoked one and a misconfigured hash all look the same in the logs.
      logger.warn(
        { cognitoError: (err as { message?: string }).message },
        'cognito refresh rejected',
      );
      throw createError(401, 'Invalid or expired refresh token');
    }
    throw mapCognitoError(err);
  }
  if (!res.AuthenticationResult) {
    throw createError(401, 'Invalid or expired refresh token');
  }
  return res.AuthenticationResult;
};

/**
 * Change the caller's password using their access token and current password.
 * The token is already verified by `authenticate`, so a NotAuthorized here means
 * the supplied current password is wrong (not an invalid session) — map it to a
 * clear 400 rather than the generic 401.
 */
export const cognitoChangePassword = async (input: {
  accessToken: string;
  previousPassword: string;
  proposedPassword: string;
}): Promise<void> => {
  try {
    await cognito.send(
      new ChangePasswordCommand({
        AccessToken: input.accessToken,
        PreviousPassword: input.previousPassword,
        ProposedPassword: input.proposedPassword,
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'NotAuthorizedException') {
      throw createError(400, 'Current password is incorrect');
    }
    throw mapCognitoError(err);
  }
};

/**
 * Whether the user has TOTP (authenticator-app) MFA ENABLED. Reads the user's own record with
 * their access token (no admin creds). `UserMFASettingList` lists the methods for which a
 * preference is set, so SOFTWARE_TOKEN_MFA being present means 2FA is on (a merely *associated*
 * but not-yet-enabled token isn't listed). Cognito is the source of truth for this.
 */
export const cognitoGetMfaEnabled = async (accessToken: string): Promise<boolean> => {
  try {
    const res = await cognito.send(new GetUserCommand({ AccessToken: accessToken }));
    return (res.UserMFASettingList ?? []).includes('SOFTWARE_TOKEN_MFA');
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Sync the user's display name into Cognito after a profile edit. Mirrors signup: the pool
 * mandates `given_name`, so we set `name` AND the split `given_name`/`family_name` together —
 * updating only `name` would leave the others on the OLD value. Admin API keyed by the user's
 * `sub` (the pool's real username; email is only an alias), so it needs the pool's admin creds.
 */
export const cognitoUpdateName = async (
  cognitoSub: string,
  fullName: string,
): Promise<void> => {
  const display = fullName.trim();
  const { given, family } = splitName(display);
  try {
    await cognito.send(
      new AdminUpdateUserAttributesCommand({
        UserPoolId: env.cognito.userPoolId,
        Username: cognitoSub,
        UserAttributes: [
          { Name: 'name', Value: display },
          { Name: 'given_name', Value: given },
          { Name: 'family_name', Value: family },
        ],
      }),
    );
  } catch (err) {
    throw mapCognitoError(err);
  }
};

/**
 * Sign out one session: revoke this refresh token (and the access tokens minted
 * from it) so it can't mint new ones. The user's other devices and tabs hold
 * their own refresh tokens and stay signed in — unlike GlobalSignOut, which
 * revokes every session the user has.
 *
 * Needs no access token, so a session whose access token has already expired can
 * still sign out. A confidential client authenticates with its secret; RevokeToken
 * takes the secret itself, not a SECRET_HASH. Idempotent — a token that is already
 * revoked, expired, or not one of ours means the session is gone, so those count
 * as success.
 */
export const cognitoLogout = async (refreshToken: string): Promise<void> => {
  try {
    await cognito.send(
      new RevokeTokenCommand({
        ClientId: env.cognito.clientId,
        ClientSecret: env.cognito.clientSecret || undefined,
        Token: refreshToken,
      }),
    );
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === 'NotAuthorizedException' || name === 'UnsupportedTokenTypeException')
      return;
    throw mapCognitoError(err);
  }
};

/**
 * Translate a Cognito SDK error into a safe HTTP error. Login failures collapse
 * to a single 401 so we never reveal whether an email exists. Unmapped errors
 * fall through as 500 in the central handler (message not leaked).
 */
export const mapCognitoError = (err: unknown): createError.HttpError | unknown => {
  if (createError.isHttpError(err)) return err; // already mapped (e.g. our 502)
  const name = (err as { name?: string }).name;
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
    // TOTP enrolment/verification rejected the code (e.g. clock drift, wrong secret).
    case 'EnableSoftwareTokenMFAException':
    case 'SoftwareTokenMFANotFoundException':
      return createError(400, 'Invalid authenticator code');
    case 'ExpiredCodeException':
      return createError(400, 'Confirmation code has expired');
    case 'UserNotConfirmedException':
      return createError(403, 'Email address is not confirmed');
    case 'NotAuthorizedException':
      // Cognito's lockout after repeated failures is also a NotAuthorized; collapsing it into the
      // generic 401 makes a correct password look wrong (and retrying only extends the lockout).
      if ((err as { message?: string }).message === 'Password attempts exceeded') {
        return createError(
          429,
          'Too many failed sign-in attempts — please wait a few minutes and try again',
          {
            code: 'PASSWORD_ATTEMPTS_EXCEEDED',
          },
        );
      }
      return createError(401, 'Incorrect email or password');
    case 'UserNotFoundException':
      return createError(401, 'Incorrect email or password');
    case 'TooManyRequestsException':
    case 'LimitExceededException':
      return createError(429, 'Too many attempts, please try again later');
    default:
      return err;
  }
};
