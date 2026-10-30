import { parentPort, workerData } from 'node:worker_threads';
import { isHttpError } from 'http-errors';
import { parseClientQuoteWorkbook } from './boxbuild.clientQuote.import.js';
import type { ClientQuoteImport } from './boxbuild.clientQuote.schema.js';

/**
 * The thread a client quote import runs in, started by boxbuild.clientQuote.import.runner.ts with
 * a memory cap and a deadline: it parses one workbook and posts back the table, or why it could not
 * be read. It holds nothing else, so a workbook that exhausts it takes down this thread only.
 */

/** What the runner hands the thread: the workbook's bytes (transferred, not copied) and its name. */
export type ClientQuoteImportJob = { bytes: Uint8Array; fileName: string };

/** What the thread posts back. `reason` is for the client; `detail` only for the log. */
export type ClientQuoteImportOutcome =
  | { ok: true; result: ClientQuoteImport }
  | { ok: false; reason: string; detail: string };

const job = workerData as ClientQuoteImportJob;
let outcome: ClientQuoteImportOutcome;
try {
  const buffer = Buffer.from(
    job.bytes.buffer,
    job.bytes.byteOffset,
    job.bytes.byteLength,
  );
  outcome = { ok: true, result: await parseClientQuoteWorkbook(buffer, job.fileName) };
} catch (err) {
  // The importer answers every failure with a 422 whose message is meant for the vendor; anything
  // else would be a fault here, and is reported as the workbook not being readable. The detail
  // carries what caused it (an ExcelJS error, say), which the vendor never sees.
  const message = err instanceof Error ? err.message : String(err);
  const cause =
    err instanceof Error && err.cause instanceof Error ? err.cause.message : null;
  outcome = {
    ok: false,
    reason: isHttpError(err) && err.expose ? message : 'The workbook could not be read.',
    detail: cause === null ? message : `${message} (${cause})`,
  };
}
parentPort?.postMessage(outcome);
