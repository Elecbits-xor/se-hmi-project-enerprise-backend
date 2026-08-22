import {
  cognitoAssociateSoftwareToken,
  cognitoRespondToTotpChallenge,
  cognitoSetTotpMfaEnabled,
  cognitoVerifySoftwareToken,
} from '../../shared/cognito.js';
import type { AuthTokens } from '../auth/auth.types.js';
import type { MfaChallengeInput, MfaVerifyInput } from './mfa.schema.js';
import type { MfaSetup, MfaStatus } from './mfa.types.js';

/**
 * TOTP (authenticator-app) MFA business logic. Cognito holds all the state, so
 * there's no repository — this layer sequences the Cognito calls and shapes the
 * responses. HTTP concerns stay in the controller. Factory (functions + DI).
 */

// Shown in the authenticator app as the account's issuer; keep it stable, since
// changing it makes existing entries look like a different account to users.
const TOTP_ISSUER = 'XOR Enterprise';

/**
 * The `otpauth://` URI authenticator apps consume to create an entry — the QR the
 * client renders encodes exactly this. Format is the Key Uri spec: the label is
 * `issuer:account`, and `issuer` is repeated as a param so apps that ignore the
 * label prefix still group it correctly. Both are URL-encoded.
 */
const otpauthUri = (secret: string, accountName: string): string => {
  const label = encodeURIComponent(`${TOTP_ISSUER}:${accountName}`);
  const params = new URLSearchParams({ secret, issuer: TOTP_ISSUER });
  return `otpauth://totp/${label}?${params.toString()}`;
};

export const createMfaService = () => {
  /**
   * Begin enrolment: associate a fresh authenticator secret with the caller and
   * return it both raw (manual entry) and as an `otpauth://` URI (QR). Not active
   * until `verify` confirms a generated code — until then login is unaffected.
   */
  const setup = async (accessToken: string, accountName: string): Promise<MfaSetup> => {
    const secretCode = await cognitoAssociateSoftwareToken(accessToken);
    return { secretCode, otpauthUri: otpauthUri(secretCode, accountName) };
  };

  /**
   * Finish enrolment: verify a code from the associated authenticator, then turn
   * MFA on as the preferred factor. Order matters — Cognito rejects enabling a
   * factor that hasn't been verified, so the verify must land first.
   */
  const verify = async (
    accessToken: string,
    input: MfaVerifyInput,
  ): Promise<MfaStatus> => {
    await cognitoVerifySoftwareToken(accessToken, input.code);
    await cognitoSetTotpMfaEnabled(accessToken, true);
    return { mfaEnabled: true };
  };

  /**
   * Turn MFA off. The access token proves identity, so no code is required — the
   * caller is already inside an authenticated session. Cognito keeps the associated
   * secret, so re-enabling later needs only a fresh `verify`.
   */
  const disable = async (accessToken: string): Promise<MfaStatus> => {
    await cognitoSetTotpMfaEnabled(accessToken, false);
    return { mfaEnabled: false };
  };

  /**
   * Complete a login stalled on the MFA challenge (public, pre-token): exchange the
   * `session` from the login response plus the current code for tokens. Same token
   * shape as `/auth/login` so the client's post-login path is identical.
   */
  const completeChallenge = async (input: MfaChallengeInput): Promise<AuthTokens> => {
    const r = await cognitoRespondToTotpChallenge(input);
    return {
      accessToken: r.AccessToken ?? '',
      idToken: r.IdToken ?? '',
      refreshToken: r.RefreshToken,
      expiresIn: r.ExpiresIn ?? 0,
      tokenType: r.TokenType ?? 'Bearer',
    };
  };

  return { setup, verify, disable, completeChallenge };
};

export type MfaService = ReturnType<typeof createMfaService>;
