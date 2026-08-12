import { createHmac, randomBytes } from 'node:crypto';

/**
 * JLCPCB Open API request signing.
 *
 * The signature covers METHOD, path (with query), a unix timestamp, a nonce, and the
 * request body, joined by newlines and HMAC-SHA256'd with the secret key.
 *
 * Ported from the reference platform's `utils/jlcpcb/signature.ts` with one correction:
 * the nonce there comes from `Math.random`, which is not a CSPRNG. A predictable nonce
 * weakens the replay protection the nonce exists to provide, so this uses
 * `crypto.randomBytes`.
 */

const NONCE_LENGTH = 32;
const NONCE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A 32-character alphanumeric nonce, from a cryptographic source. */
const generateNonce = (): string => {
  // Rejection-free mapping is unnecessary here — the alphabet is 62 chars and a byte is
  // 256 values, so modulo bias is ~3%. Nonces need uniqueness, not uniformity.
  const bytes = randomBytes(NONCE_LENGTH);
  let nonce = '';
  for (let i = 0; i < NONCE_LENGTH; i += 1) {
    nonce += NONCE_ALPHABET[bytes[i] % NONCE_ALPHABET.length];
  }
  return nonce;
};

export interface JlcpcbCredentials {
  appId: string;
  accessKey: string;
  secretKey: string;
}

export interface SignedRequest {
  /** The Authorization header value. */
  authorization: string;
  /**
   * The exact body string that was signed. It MUST be the bytes sent on the wire —
   * re-serializing the object (different key order, different number formatting) yields
   * a different string and the signature no longer verifies.
   */
  body: string;
}

/**
 * Sign a request. Returns both the header and the serialized body, deliberately together:
 * separating them is how the "re-serialize and break the signature" bug happens.
 */
export const signJlcpcbRequest = (
  method: string,
  url: string,
  payload: unknown,
  credentials: JlcpcbCredentials,
): SignedRequest => {
  const { pathname, search } = new URL(url);
  const path = `${pathname}${search}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = generateNonce();
  const body = JSON.stringify(payload);

  const stringToSign = `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${body}\n`;
  const signature = createHmac('sha256', Buffer.from(credentials.secretKey, 'utf8'))
    .update(stringToSign, 'utf8')
    .digest('base64');

  // JLCPCB's own scheme name and parameter order. The quoting is part of the format.
  const authorization =
    `JOP appid="${credentials.appId}",accesskey="${credentials.accessKey}",` +
    `nonce="${nonce}",timestamp="${timestamp}",signature="${signature}"`;

  return { authorization, body };
};
