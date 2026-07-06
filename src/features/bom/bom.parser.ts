import ExcelJS from 'exceljs';
import createError from 'http-errors';
import { extname } from 'node:path';
import { converse } from '../../shared/bedrock.js';
import type { UploadedFile } from '../uploads/upload.types.js';
import { BOM_SYSTEM_PROMPT } from './bom.prompt.js';

/** Escape a value for a CSV cell. */
const csvCell = (value: string): string =>
  /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** Convert the first worksheet of an .xlsx workbook into CSV text. */
const xlsxToCsv = async (buffer: Buffer): Promise<string> => {
  const workbook = new ExcelJS.Workbook();
  // @types/node 22 types Buffer generically; exceljs's types predate that, so
  // bridge them here (the runtime value is a valid Buffer either way).
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw createError(422, 'The spreadsheet has no sheets');

  const lines: string[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let col = 1; col <= sheet.columnCount; col++) {
      cells.push(csvCell(row.getCell(col).text));
    }
    lines.push(cells.join(','));
  });
  return lines.join('\n');
};

/**
 * Turn an uploaded BOM file into CSV text for the model. We send text (not the
 * binary file) so we're bounded by the model's context window, not Bedrock's
 * per-document size limit — the CSV of even a large spreadsheet is small.
 */
const toCsv = async (file: UploadedFile): Promise<string> => {
  const ext = extname(file.originalName).toLowerCase();
  if (ext === '.csv') return file.buffer.toString('utf8');
  if (ext === '.xlsx') return xlsxToCsv(file.buffer);
  throw createError(400, 'Unsupported BOM file type (use .csv or .xlsx)');
};

/** Parse the model's text into JSON, tolerating stray code fences. */
const parseAiJson = (raw: string): unknown => {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw createError(502, 'The AI returned an unreadable response');
  }
};

const isAiError = (value: unknown): value is { error: string } =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as { error?: unknown }).error === 'string';

/**
 * Extract structured BOM JSON from an uploaded spreadsheet via Bedrock.
 *
 * Runs BEFORE the S3 upload, so when the AI reports the file isn't a valid BOM
 * (`{ error }`), we throw a 422 with that message and nothing is stored.
 */
export const extractBom = async (file: UploadedFile): Promise<unknown> => {
  const csv = await toCsv(file);

  if (!csv) {
    throw createError(422, `File "${file.originalName}" is empty`);
  }

  const parsed = parseAiJson(
    await converse({ system: BOM_SYSTEM_PROMPT, content: [{ text: csv }] }),
  );

  // The AI signals an invalid BOM by returning { error: "..." }.
  if (isAiError(parsed)) {
    throw createError(422, parsed.error, { code: 'INVALID_BOM_FILE' });
  }

  return parsed;
};
