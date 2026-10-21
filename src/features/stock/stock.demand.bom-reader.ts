import { isHttpError } from 'http-errors';
import type { Logger } from 'pino';
import type { BomType } from '../../shared/constants/constants.js';
import { extractBom } from '../bom/bom.parser.js';
import type { BomRow } from '../bom/bom.types.js';

/** A stored file to read as a BOM. */
export type BomFileToRead = {
  documentId: string;
  filename: string;
  filekey: string;
  bomType: BomType;
};

export type ReadBomFile = { ok: true; rows: BomRow[] } | { ok: false; reason: string };

/*
 * Parsed files, by document id. A stored document's bytes never change (a new upload is a new
 * document), so a parse is good for the life of the process; without it every stock check of a
 * box build would download and re-parse each of its BOMs. Bounded, oldest out first, so the
 * memory it holds stays small whatever is read.
 */
const PARSED_CACHE_LIMIT = 200;
const parsedByDocument = new Map<string, ReadBomFile>();

const remember = (documentId: string, result: ReadBomFile): ReadBomFile => {
  parsedByDocument.set(documentId, result);
  if (parsedByDocument.size > PARSED_CACHE_LIMIT) {
    const oldest = parsedByDocument.keys().next().value;
    if (oldest !== undefined) parsedByDocument.delete(oldest);
  }
  return result;
};

/**
 * Reads a box build's BOM attachments as rows, with the same parser an assembly BOM upload uses.
 * Factory + DI: the byte source is injected, so the parsing and caching are testable without S3.
 *
 * Never throws for one bad file. A file that is not a readable BOM (a PDF, a sheet with no MPN
 * column) comes back as a reason, and is remembered, since reading it again cannot change the
 * answer. A fetch failure comes back as a reason too, but is NOT remembered: storage may answer
 * next time.
 */
export const createBomFileReader = (deps: {
  fetchObject: (key: string) => Promise<Buffer>;
  log?: Logger;
}) => {
  const { fetchObject, log } = deps;

  return async (file: BomFileToRead): Promise<ReadBomFile> => {
    const cached = parsedByDocument.get(file.documentId);
    if (cached) return cached;

    let buffer: Buffer;
    try {
      buffer = await fetchObject(file.filekey);
    } catch (err) {
      log?.warn(
        { err, documentId: file.documentId },
        'box build bom file could not be fetched for the stock check',
      );
      return { ok: false, reason: 'The file could not be fetched from storage' };
    }

    try {
      const rows = await extractBom(
        { originalName: file.filename, mimeType: '', size: buffer.length, buffer },
        file.bomType,
      );
      return remember(file.documentId, { ok: true, rows });
    } catch (err) {
      // The parser rejects a file it cannot read with a client error naming the problem; that
      // message is the reason. Anything else (a corrupt workbook the spreadsheet library chokes
      // on) is reported generically and not remembered, so its detail stays in the log.
      if (isHttpError(err) && err.status < 500) {
        log?.info(
          { documentId: file.documentId, bomType: file.bomType, reason: err.message },
          'box build bom file is not a readable bom',
        );
        return remember(file.documentId, { ok: false, reason: err.message });
      }
      log?.warn(
        { err, documentId: file.documentId, bomType: file.bomType },
        'box build bom file failed to parse for the stock check',
      );
      return { ok: false, reason: 'The file could not be read as a BOM' };
    }
  };
};

export type BomFileReader = ReturnType<typeof createBomFileReader>;
