import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import createError from 'http-errors';
import type { Logger } from 'pino';
import type {
  ClientQuoteImportJob,
  ClientQuoteImportOutcome,
} from './boxbuild.clientQuote.import.worker.js';
import type { ClientQuoteImport } from './boxbuild.clientQuote.schema.js';

/**
 * Runs a client quote import (boxbuild.clientQuote.import.ts) on its own thread, so no workbook can
 * take the API down with it. ExcelJS builds a model of every sheet, and a small file can describe
 * one far larger than its bytes; in the API's own thread such a parse could block every request
 * for minutes or exhaust the heap and end the process, which no try/catch survives. On a worker it
 * runs under a heap cap and a deadline: past either the thread is ended and the import answers 422,
 * and the API never notices. The workbook's bytes are transferred to the thread, not shared.
 *
 * Workers are started per import and limited per process: an import is an occasional admin act,
 * and each one may hold up to the heap cap while it runs.
 */

/**
 * Where a thread starts. Compiled (`node dist/…`), the worker module beside this one. Under tsx (this
 * module is the .ts source) a thread has no TypeScript loader of its own — Node runs a process's
 * `--import` preloads, tsx's included, on the main thread only — so it starts from a one-line
 * module that registers tsx's hooks in the thread, then imports the .ts worker through them: the
 * worker's imports name .js files that exist only as .ts.
 */
const workerEntry = (): URL => {
  const extension = extname(fileURLToPath(import.meta.url));
  const worker = new URL(
    `./boxbuild.clientQuote.import.worker${extension}`,
    import.meta.url,
  );
  if (extension !== '.ts') return worker;
  const tsx = import.meta.resolve('tsx/esm/api');
  const boot = `import { register } from ${JSON.stringify(tsx)}; register(); await import(${JSON.stringify(worker.href)});`;
  return new URL(`data:text/javascript,${encodeURIComponent(boot)}`);
};

export type ClientQuoteImportLimits = {
  /** The thread's old-space heap. The Schneider workbook peaks at ~200 MB. */
  heapMb: number;
  /** How long a parse may take. The Schneider workbook takes ~2-3 s. */
  timeoutMs: number;
  /** Imports one process runs at once; past it an import is refused with 429. */
  maxConcurrent: number;
};

const DEFAULT_LIMITS: ClientQuoteImportLimits = {
  heapMb: 512,
  timeoutMs: 20_000,
  maxConcurrent: 1,
};

const TOO_COMPLEX = 'The workbook is too large or complex to import.';

const importFailed = (reason: string) =>
  createError(422, reason, { code: 'BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED' });

/** The importer behind POST …/client-quote/import, with its limits. Functions + DI: the limits and
 *  the worker module are arguments, so a check can run it with a short deadline or a small heap. */
export const createClientQuoteImportRunner = (
  limits: ClientQuoteImportLimits = DEFAULT_LIMITS,
  workerUrl: URL = workerEntry(),
) => {
  let running = 0;

  /**
   * Parse one workbook on a fresh thread. 429 BOXBUILD_CLIENT_QUOTE_IMPORT_BUSY while the process
   * is already running `maxConcurrent` imports; 422 BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED for a
   * workbook that cannot be read, or that outruns the heap or the deadline. The slot is given back
   * only once the thread has ended, so an abandoned parse never runs beside the next one.
   */
  const run = async (
    workbook: { buffer: Buffer; fileName: string },
    log: Logger,
  ): Promise<ClientQuoteImport> => {
    if (running >= limits.maxConcurrent) {
      throw createError(
        429,
        'Another workbook is being imported; try again in a moment',
        {
          code: 'BOXBUILD_CLIENT_QUOTE_IMPORT_BUSY',
        },
      );
    }
    running += 1;
    const started = Date.now();
    // A copy the thread can own: the upload's buffer may share its memory with other buffers, and
    // transferring that memory would detach them all.
    const bytes = new Uint8Array(workbook.buffer);
    const job: ClientQuoteImportJob = { bytes, fileName: workbook.fileName };
    let worker: Worker | null = null;
    try {
      const thread = new Worker(workerUrl, {
        workerData: job,
        transferList: [bytes.buffer],
        resourceLimits: { maxOldGenerationSizeMb: limits.heapMb },
      });
      worker = thread;
      return await new Promise<ClientQuoteImport>((resolve, reject) => {
        // The thread answers at most once, but may also fail, run out of time and exit: the
        // first of those decides, and the rest are the same ending seen again.
        let settled = false;
        const settle = (finish: () => void) => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          finish();
        };
        const fields = () => ({
          bytes: workbook.buffer.length,
          ms: Date.now() - started,
        });
        const deadline = setTimeout(
          () =>
            settle(() => {
              log.warn(
                { ...fields(), timeoutMs: limits.timeoutMs },
                'client quote import ran past its deadline; worker ended',
              );
              reject(importFailed(TOO_COMPLEX));
            }),
          limits.timeoutMs,
        );
        thread.once('message', (outcome: ClientQuoteImportOutcome) =>
          settle(() => {
            if (outcome.ok) {
              resolve(outcome.result);
              return;
            }
            // A workbook refused for what it holds: the detail says why, for whoever is asked.
            log.info(
              { ...fields(), detail: outcome.detail },
              'client quote workbook refused',
            );
            reject(importFailed(outcome.reason));
          }),
        );
        thread.once('error', (err: Error & { code?: string }) =>
          settle(() => {
            if (err.code === 'ERR_WORKER_OUT_OF_MEMORY') {
              log.warn(
                { ...fields(), heapMb: limits.heapMb },
                'client quote import ran out of memory; worker ended',
              );
              reject(importFailed(TOO_COMPLEX));
              return;
            }
            // The thread catches every failure of the parse, so this is a fault of ours (the
            // worker module missing, say), answered as unreadable but logged as an error.
            log.error({ ...fields(), err }, 'client quote import worker failed');
            reject(importFailed('The workbook could not be read.'));
          }),
        );
        thread.once('exit', (exitCode) =>
          settle(() => {
            log.error(
              { ...fields(), exitCode },
              'client quote import worker exited unanswered',
            );
            reject(importFailed('The workbook could not be read.'));
          }),
        );
      });
    } finally {
      // Ends a thread still running past its deadline; resolves at once for one already done.
      await worker?.terminate();
      running -= 1;
    }
  };

  return { run };
};

export type ClientQuoteImportRunner = ReturnType<typeof createClientQuoteImportRunner>;

/** The process's import runner: one concurrency limit shared by every request. */
export const clientQuoteImportRunner = createClientQuoteImportRunner();
