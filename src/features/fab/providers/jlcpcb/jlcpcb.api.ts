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

/**
 * What the caller gets back: a payload, or a reason there isn't one.
 *
 * `data` on the FAILURE arm is the point of this shape. JLCPCB refuses a spec with HTTP 200
 * and a body like `{"success":false,"code":2909,"message":"Mark on PCB option only supports
 * ..."}`. Reducing that to `invalid_params` and dropping the body leaves nobody able to say
 * WHICH parameter it objected to - the attempt row records that we were refused, not why,
 * and the only way to find out is to re-probe the API by hand. It is absent only when there
 * was no answer to keep: no credentials, a timeout, a dead socket.
 */
export type JlcpcbQuoteResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: FabQuoteFailureReason; detail?: string; data?: unknown };

/** Credentials, or undefined when this deployment has none configured. */
const credentials = (): JlcpcbCredentials | undefined => {
  const { appId, accessKey, secretKey } = env.jlcpcb;
  if (!appId || !accessKey || !secretKey) return undefined;
  return { appId, accessKey, secretKey };
};

/** Whether quoting is possible at all here — lets the service skip the call cleanly. */
export const isJlcpcbConfigured = (): boolean => credentials() !== undefined;

// A vendor body is stored verbatim on the attempt row, so cap what we keep: an error page
// or an HTML redirect can be enormous and nothing past the first lines is diagnostic.
const MAX_STORED_BODY_CHARS = 4_000;

/**
 * The body as JSON when it parses, otherwise the raw text - so a failure always carries
 * whatever arrived. Reads as text and parses here rather than calling `.json()`: a body can
 * only be consumed once, so `.json()` throwing would take the raw text with it, which is
 * exactly the case where seeing what came back matters most. Returns undefined only when the
 * body cannot be read at all.
 */
const readBody = async (response: Response): Promise<unknown> => {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text.slice(0, MAX_STORED_BODY_CHARS);
  }
};

/** JLCPCB's own `code` + `message`, when the body carries them - so the reason a spec was
 *  refused reads out of the log line without opening the stored payload. */
const vendorDetail = (payload: unknown): string | undefined => {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { code, message } = payload as { code?: unknown; message?: unknown };
  if (typeof message !== 'string') return undefined;
  return typeof code === 'number' ? `${code} ${message}` : message;
};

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
    // An error body usually names the parameter JLCPCB objected to; `HTTP 400` alone never
    // does. Read it before giving up - a body we cannot read is not worth failing over.
    const data = await readBody(response);
    return {
      ok: false,
      reason,
      detail: vendorDetail(data) ?? `HTTP ${response.status}`,
      data,
    };
  }

  const payload = await readBody(response);
  if (typeof payload === 'string' || payload === undefined) {
    // Parsing failed, so what came back was not JSON. That is not a price - but the text is
    // kept, because an HTML error page says more than "non-JSON body" does.
    return {
      ok: false,
      reason: 'no_price',
      detail: 'JLCPCB returned a non-JSON body',
      data: payload,
    };
  }

  // JLC answers 200 with a success flag; a false flag is a rejected spec, not a
  // transport problem, so it is terminal.
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'success' in payload &&
    (payload as { success?: unknown }).success === false
  ) {
    // Keep the body. It carries JLCPCB's own code and message (e.g. `2909 Mark on PCB
    // option only supports ...`), which is the only description of what it objected to
    // that anyone will ever get.
    return {
      ok: false,
      reason: 'invalid_params',
      detail: vendorDetail(payload) ?? 'JLCPCB rejected the parameters',
      data: payload,
    };
  }

  return { ok: true, data: payload };
};
