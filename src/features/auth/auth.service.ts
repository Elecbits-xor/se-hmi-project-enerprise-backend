import createError from 'http-errors';
import {
  cognitoAdminDeleteUser,
  cognitoChangePassword,
  cognitoConfirmForgotPassword,
  cognitoConfirmSignUp,
  cognitoForgotPassword,
  cognitoLogin,
  cognitoLogout,
  cognitoRefresh,
  cognitoResendConfirmationCode,
  cognitoSignUp,
} from '../../shared/cognito.js';
import type { AuthenticationResultType } from '@aws-sdk/client-cognito-identity-provider';
import type { PortalType } from '../../shared/constants/constants.js';
import { slugify } from '../../shared/helpers/helpers.js';
import { toEmailLookupResult } from './auth.dto.js';
import type { AuthRepository } from './auth.repository.js';
import type {
  AuthTokens,
  EmailLookupResult,
  LoginResult,
  SignupResult,
} from './auth.types.js';
import type {
  ChangePasswordInput,
  ConfirmInput,
  EmailLookupInput,
  ForgotPasswordInput,
  LoginInput,
  LogoutInput,
  RefreshInput,
  ResendCodeInput,
  ResetPasswordInput,
  SignupInput,
} from './auth.schema.js';

/** Shape Cognito's auth result into our token response (shared by login + refresh). */
const toAuthTokens = (r: AuthenticationResultType): AuthTokens => ({
  accessToken: r.AccessToken ?? '',
  idToken: r.IdToken ?? '',
  refreshToken: r.RefreshToken,
  expiresIn: r.ExpiresIn ?? 0,
  tokenType: r.TokenType ?? 'Bearer',
});

/**
 * Auth business logic. Cognito is the identity provider (via src/shared/cognito);
 * the injected repository keeps our DB in sync. HTTP concerns stay in the
 * controller. Factory function (functions + DI, no classes).
 */
export const createAuthService = (deps: { repo: AuthRepository }) => {
  const { repo } = deps;

  /**
   * Register an email/password user in Cognito, create their organization, and
   * make them the owner of it *on the portal they signed up through* — all
   * mirrored into our DB. The org name must be unique.
   *
   * `portalType` comes from the caller (the route's bound portal), never from the
   * body: the face of a brand-new org is decided by the front door it walked in.
   */
  const signup = async (
    input: SignupInput,
    portalType: PortalType,
  ): Promise<SignupResult> => {
    const orgSlug = slugify(input.orgName);
    if (!orgSlug) {
      throw createError(400, 'Organization name must contain letters or numbers', {
        code: 'INVALID_ORG_NAME',
      });
    }

    // Reject a taken org name before creating the Cognito user, so a normal
    // "name already exists" never orphans a Cognito identity.
    // Rejects even when the existing org has no membership on *this* portal, so a
    // customer org can't add a vendor face by signing up. Deliberate for now —
    // joining needs the first-owner rule and notifications (docs/14 D2).
    const existingOrg = await repo.findOrgBySlug(orgSlug);
    if (existingOrg) {
      throw createError(409, 'An organization with this name already exists', {
        code: 'ORG_EXISTS',
      });
    }

    const cognitoSub = await cognitoSignUp({
      email: input.email,
      password: input.password,
      fullName: input.fullName,
    });

    // Cognito identity now exists. If DB provisioning fails (a concurrent org-slug race, or any
    // DB error), delete that identity — otherwise the email is orphaned: it can't log in (no
    // `users` row) and can't re-sign-up (Cognito reports the account exists). The cleanup is
    // best-effort; the original error is always what surfaces to the caller.
    let provisioned;
    try {
      provisioned = await repo.provisionSignup({
        email: input.email,
        cognitoSub,
        fullName: input.fullName,
        orgName: input.orgName,
        orgSlug,
        portalType,
      });
    } catch (err) {
      await cognitoAdminDeleteUser(input.email).catch(() => undefined);
      throw err;
    }

    const { user, org, membership } = provisioned;
    return {
      userId: user.id,
      email: user.email,
      orgId: org.id,
      portalType: membership.portalType,
      role: membership.role,
      confirmed: false,
    };
  };

  /** Confirm the signup with the emailed code, then flag the email verified. */
  const confirm = async (input: ConfirmInput): Promise<void> => {
    await cognitoConfirmSignUp(input.email, input.code);
    await repo.markEmailVerified(input.email);
  };

  /** Resend the signup confirmation code to an unconfirmed user's email. */
  const resendCode = async (input: ResendCodeInput): Promise<void> => {
    await cognitoResendConfirmationCode(input.email);
  };

  /** Start a password reset — Cognito emails a reset code. */
  const forgotPassword = async (input: ForgotPasswordInput): Promise<void> => {
    await cognitoForgotPassword(input.email);
  };

  /** Complete a password reset with the emailed code and a new password. */
  const resetPassword = async (input: ResetPasswordInput): Promise<void> => {
    await cognitoConfirmForgotPassword({
      email: input.email,
      code: input.code,
      newPassword: input.newPassword,
    });
  };

  /**
   * Exchange email/password for Cognito tokens — unless the account has TOTP MFA
   * on, in which case the password was accepted but the caller must still finish
   * with a one-time code. That case returns the MFA challenge (not tokens); the
   * client completes it via `mfa/challenge`. The `mfaRequired` flag is the
   * discriminant the controller/serializer and the client both switch on.
   */
  const login = async (
    input: LoginInput,
    portalType: PortalType,
  ): Promise<LoginResult> => {
    const r = await cognitoLogin(input.email, input.password);

    // Password accepted — but only let them in through a portal they actually hold a face on.
    // Otherwise the token would authenticate yet reach nothing here (every org route 403s), so a
    // clean "no <portal> access" beats a working-but-useless token. Runs before the MFA branch
    // so a wrong-portal login isn't asked for a code it can't use.
    const portals = await repo.findPortalTypesByEmail(input.email);
    if (!portals.includes(portalType)) {
      throw createError(403, `This account has no ${portalType} access`, {
        code: 'NO_PORTAL_ACCESS',
      });
    }

    if (r.status === 'mfaRequired') {
      return { mfaRequired: true, session: r.session, email: input.email };
    }
    return toAuthTokens(r.tokens);
  };

  /**
   * Sign in through the ADMIN door.
   *
   * Separate from `login` above because there is no face to pass: an admin membership does not
   * exist. The org switches the portal on with `admin_portal_enabled`, and everyone already
   * inside that org may use it — so the gate asks whether this email belongs to any such org,
   * which is exactly what `findPortalTypesByEmail` already derives.
   *
   * Runs after the password and before the MFA branch, like the portal gate it mirrors: an
   * account that administers nothing should not be asked for a code it cannot use.
   */
  const loginAdmin = async (input: LoginInput): Promise<LoginResult> => {
    const r = await cognitoLogin(input.email, input.password);

    const portals = await repo.findPortalTypesByEmail(input.email);
    if (!portals.includes('admin')) {
      throw createError(403, 'This account has no admin access', {
        code: 'NO_PORTAL_ACCESS',
      });
    }

    if (r.status === 'mfaRequired') {
      return { mfaRequired: true, session: r.session, email: input.email };
    }
    return toAuthTokens(r.tokens);
  };

  /**
   * Which portals an email can sign in through, asked before there is a session.
   *
   * An unknown email is a 200 with an empty array, not a 404: the caller is
   * unauthenticated, and "no such account" and "an account with no memberships"
   * are the same answer as far as a sign-in page is concerned. It still reveals
   * that *something* exists for an email that has memberships — unavoidable for a
   * pre-login portal chooser — so this route wants a rate limit in front of it.
   * Listing the orgs too widens that: an unauthenticated caller now learns which
   * companies an email belongs to and its role in each, not only which doors exist.
   *
   * `portalTypes` stays at most three entries (one per portal); `organizations`
   * lists every org the email is owner of or was added to, with its portals there.
   */
  const lookupEmail = async (input: EmailLookupInput): Promise<EmailLookupResult> => {
    const rows = await repo.findMembershipsByEmail(input.email);
    return toEmailLookupResult(input.email, rows);
  };

  /**
   * Exchange a refresh token for a fresh access/ID token. Cognito doesn't re-issue
   * the refresh token here, so the response's `refreshToken` is usually absent and
   * the client keeps its existing one.
   */
  const refresh = async (input: RefreshInput): Promise<AuthTokens> => {
    // The SECRET_HASH is keyed by the pool's username (the sub), which the refresh
    // token doesn't carry — so resolve it from the email the client sends. An
    // unknown email collapses into the same 401 as a bad token: whether an account
    // exists isn't something an unauthenticated caller should learn here.
    const cognitoSub = await repo.findCognitoSubByEmail(input.email);
    if (!cognitoSub) throw createError(401, 'Invalid or expired refresh token');

    const r = await cognitoRefresh(input.refreshToken, cognitoSub);
    return toAuthTokens(r);
  };

  /**
   * Sign out this session only: revoke the refresh token the client holds. Other
   * devices keep their own refresh tokens and stay signed in.
   */
  const logout = async (input: LogoutInput): Promise<void> => {
    await cognitoLogout(input.refreshToken);
  };

  /** Change the caller's password (authenticated; verifies the current password). */
  const changePassword = async (
    accessToken: string,
    input: ChangePasswordInput,
  ): Promise<void> => {
    await cognitoChangePassword({
      accessToken,
      previousPassword: input.currentPassword,
      proposedPassword: input.newPassword,
    });
  };

  return {
    signup,
    confirm,
    resendCode,
    forgotPassword,
    resetPassword,
    login,
    loginAdmin,
    lookupEmail,
    refresh,
    logout,
    changePassword,
  };
};

export type AuthService = ReturnType<typeof createAuthService>;
