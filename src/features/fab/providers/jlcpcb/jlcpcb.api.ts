import { env } from '../../../../config/env.js';
import type { FabQuoteFailureReason } from '../../fab.constants.js';
import { signJlcpcbRequest } from './jlcpcb.signature.js';
import type { JlcpcbCredentials } from './jlcpcb.signature.js';

/**
 * JLCPCB Open API client — one call, `calculate`, which prices a board.
 *
 * Modelled on the distributor providers in features/component-sourcing/providers: it
 * never throws for a provider-side problem. Every failure comes back as a `reason` code so
 * the caller can record the attempt (see fab_quote_attempts) rather than losing it, and
 * so a provider outage can't fail a project create.
 */

const CALCULATE_PATH = '/overseas/openapi/pcb/calculate';
// Long enough for a slow quote, short enough that a hung vendor doesn't hold the
// request. JLC typically answers in well under a second.
const REQUEST_TIMEOUT_MS = 15_000;

/** What the caller gets back: a payload, or a reason there isn't one. Never both. */
export type JlcpcbQuoteResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: FabQuoteFailureReason; detail?: string };

/** Credentials, or undefined when this deployment has none configured. */
const credentials = (): JlcpcbCredentials | undefined => {
  const { appId, accessKey, secretKey } = env.jlcpcb;
  if (!appId || !accessKey || !secretKey) return undefined;
  return { appId, accessKey, secretKey };
};

/** Whether quoting is possible at all here — lets the service skip the call cleanly. */
export const isJlcpcbConfigured = (): boolean => credentials() !== undefined;

/** Map an HTTP status to a reason, keeping the terminal/transient split meaningful. */
const reasonForStatus = (status: number): FabQuoteFailureReason => {
  if (status === 401 || status === 403) return 'auth_error';
  if (status === 429) return 'rate_limited';
  // 4xx other than the above means JLC rejected the board parameters themselves —
  // terminal, because retrying the same spec will fail the same way.
  if (status >= 400 && status < 500) return 'invalid_params';
  return 'server_error';
};

/**
 * Price a board. `params` is the vendor-shaped payload from the material mappers.
 *
 * One retry, and only for a transient failure: re-sending a spec JLC has already
 * rejected just costs latency. The signature is regenerated per attempt because it
 * carries a timestamp and nonce.
 */
export const requestJlcpcbQuote = async (
  params: unknown,
  attempt = 1,
): Promise<JlcpcbQuoteResult> => {
  const creds = credentials();
  if (!creds) return { ok: false, reason: 'credentials_missing' };

  const url = `${env.jlcpcb.baseUrl}${CALCULATE_PATH}`;
  // The signed string and the sent bytes must be identical — hence the body comes back
  // from the signer rather than being re-serialized here.
  const { authorization, body } = signJlcpcbRequest('POST', url, params, creds);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    // AbortSignal.timeout throws a TimeoutError; anything else here is a network failure.
    const isTimeout = error instanceof Error && error.name === 'TimeoutError';
    const reason: FabQuoteFailureReason = isTimeout ? 'timeout' : 'server_error';
    if (attempt === 1) return requestJlcpcbQuote(params, 2);
    return {
      ok: false,
      reason,
      detail: error instanceof Error ? error.message : 'network error',
    };
  }

  if (!response.ok) {
    const reason = reasonForStatus(response.status);
    const transient = reason === 'rate_limited' || reason === 'server_error';
    if (transient && attempt === 1) return requestJlcpcbQuote(params, 2);
    return { ok: false, reason, detail: `HTTP ${response.status}` };
  }

  // A 200 with an empty or non-JSON body would make `.json()` throw; that's not a price,
  // so treat it as a terminal no_price rather than letting it escape the client's
  // never-throws contract.
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, reason: 'no_price', detail: 'JLCPCB returned a non-JSON body' };
  }

  // JLC answers 200 with a success flag; a false flag is a rejected spec, not a
  // transport problem, so it is terminal.
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'success' in payload &&
    (payload as { success?: unknown }).success === false
  ) {
    return {
      ok: false,
      reason: 'invalid_params',
      detail: 'JLCPCB rejected the parameters',
    };
  }

  return { ok: true, data: payload };
};
