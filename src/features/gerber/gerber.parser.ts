import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import type { UploadedFile } from '../uploads/upload.types.js';
import type { GerberExtraction } from './gerber.types.js';

/**
 * Client for the external Gerber parser — the service that opens an archive and
 * derives the board spec (size, layer count, stack-up), the copper/drill numbers, a
 * DFM report and preview images from it.
 *
 * It is the Gerber equivalent of `bom.parser.ts`, but the work happens off-box: the
 * parse needs a Gerber/Excellon toolchain we don't run in this process, so this module
 * owns only the HTTP call, its timeout, and the translation of the parser's failures
 * into our error codes.
 *
 * Optional by design: with `GERBER_PARSER_URL` unset there is nothing to call, so
 * `extractGerber` logs the missing config and returns `undefined` instead of throwing —
 * the upload then stores the archive with no parse rather than failing on a config gap.
 */

const EXTRACT_PATH = '/default/extract';

// Client-owned request tuning (not deployment config). The archive is uploaded to the
// parser inside this window, so the bound covers the transfer of a file up to the
// gerber upload cap as well as the parse itself.
const REQUEST_TIMEOUT_MS = 120_000;

/**
 * Read a string field out of the parser's error envelope (`{ success: false, message,
 * error }`). Only `message` is ever shown to the caller: `error` is the parser's own
 * diagnostic and has been seen to carry a stack trace, so it is logged and no more.
 */
const parserField = (body: unknown, field: 'message' | 'error'): string | undefined => {
  if (typeof body !== 'object' || body === null) return undefined;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
};

/**
 * Parse one uploaded Gerber archive, or `undefined` when the parse doesn't happen.
 *
 * NEVER throws. It runs as the upload pipeline's `process` hook, where a throw aborts
 * the whole batch and stores nothing — and the parse is derived data, not the thing the
 * customer came to store. So every failure (no URL configured, the service down or
 * timing out, a 5xx, an archive it refuses) is logged and returns `undefined`, and the
 * upload proceeds with `extracted_gerber` null. The one cost of that choice: a zip the
 * parser can't read is no longer rejected at upload time.
 *
 * The level says whose fault it is — `warn` when the archive was refused, `error` when
 * the parser was unreachable or broke. There is deliberately no retry: the request
 * re-uploads the whole archive (up to the 100 MB config cap), so a second attempt
 * doubles the slowest part of the request for a call that has already spent its timeout.
 */
export const extractGerber = async (
  file: UploadedFile,
): Promise<GerberExtraction | undefined> => {
  const baseUrl = env.gerberParser.baseUrl;
  if (!baseUrl) {
    logger.warn(
      { filename: file.originalName },
      'GERBER_PARSER_URL is not set — storing archive without a parse',
    );
    return undefined;
  }

  // GERBER_PARSER_URL is meant to be host-only, but a value that already ends in the stage
  // ('…/default') produced '/default/default/extract' and a 404 on every upload. Accept both.
  const url = `${baseUrl.replace(/\/+$/, '').replace(/\/default$/, '')}${EXTRACT_PATH}`;

  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }),
    file.originalName,
  );

  const startedAt = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      // No content-type header on purpose: fetch sets multipart/form-data and, crucially,
      // the boundary from the FormData body. Setting it by hand omits the boundary and
      // the parser cannot read the request.
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    logger.error(
      { filename: file.originalName, size: file.size, err },
      'gerber parser is unavailable — storing archive without a parse',
    );
    return undefined;
  }

  // The body is JSON on both the success and the documented failure paths, but a
  // gateway error (or a Lambda that died mid-response) can still return HTML.
  const body: unknown = await res.json().catch(() => undefined);

  if (!res.ok) {
    const context = {
      filename: file.originalName,
      status: res.status,
      message: parserField(body, 'message'),
      detail: parserField(body, 'error'),
    };
    // Split by whose fault it is — the level is the only difference, since neither
    // outcome stops the upload. A 4xx is the archive's problem (not a zip, no
    // Gerber/Excellon files inside): expected enough to be a warning, and the parser's
    // own message says which. A 5xx is ours and worth an error in the logs.
    if (res.status < 500) {
      logger.warn(context, 'gerber parser rejected the archive — storing it unparsed');
    } else {
      logger.error(context, 'gerber parser failed — storing archive without a parse');
    }
    return undefined;
  }

  // A 200 whose payload says `success: false` is the same refusal as a 4xx — don't store
  // an envelope with no spec in it.
  const payload = body as ({ success?: unknown } & Record<string, unknown>) | undefined;
  if (!payload || payload.success !== true) {
    logger.warn(
      {
        filename: file.originalName,
        message: parserField(body, 'message'),
        detail: parserField(body, 'error'),
      },
      'gerber parser returned an unsuccessful payload — storing archive without a parse',
    );
    return undefined;
  }

  logger.info(
    {
      filename: file.originalName,
      size: file.size,
      jobId: payload.job_id,
      durationMs: Date.now() - startedAt,
    },
    'gerber archive parsed',
  );

  // `success` is dropped — every stored extraction is a successful one, and keeping the
  // flag would only invite a reader to branch on it. Everything else is kept verbatim.
  const { success: _success, ...extraction } = payload;
  return extraction;
};
