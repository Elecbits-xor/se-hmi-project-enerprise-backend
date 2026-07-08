import ExcelJS from 'exceljs';
import createError from 'http-errors';
import { extname } from 'node:path';
import { converse } from '../../shared/bedrock.js';
import {
  BOM_DETECT_MAX_TOKENS,
  BOM_DETECT_SAMPLE_RECORDS,
  BOM_HEADER_ALIASES,
  BOM_HEADER_KEYS,
  type BomHeaderKey,
} from '../../shared/constants/constants.js';
import type { UploadedFile } from '../uploads/upload.types.js';
import { HEADER_DETECTION_PROMPT } from './bom.prompt.js';
import type { BomRow, HeaderIndexMap, HeaderRowResult } from './bom.types.js';

/** Escape a value for a CSV cell (quote it if it contains comma/quote/newline). */
const escapeCsvCell = (value: string): string =>
  /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

/** Convert the FIRST worksheet of an .xlsx workbook into CSV text. */
const xlsxToCsv = async (buffer: Buffer): Promise<string> => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw createError(422, 'The spreadsheet has no sheets');

  const lines: string[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    for (let col = 1; col <= sheet.columnCount; col++) {
      cells.push(escapeCsvCell(row.getCell(col).text));
    }
    lines.push(cells.join(','));
  });
  return lines.join('\n');
};

/** Dispatch by extension to produce CSV text. */
const fileToCsv = async (file: UploadedFile): Promise<string> => {
  const ext = extname(file.originalName).toLowerCase();
  if (ext === '.csv') return file.buffer.toString('utf8');
  if (ext === '.xlsx') return xlsxToCsv(file.buffer);
  throw createError(400, 'Unsupported BOM file type (use .csv or .xlsx)');
};

/** Normalise a cell so labels compare regardless of case/spacing/punctuation. */
const normalizeCell = (value: unknown): string =>
  String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/[._#:]+$/g, '')
    .replace(/[_\-\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Built once: normalised alias -> the anchor column it identifies.
const aliasToAnchor = new Map<string, BomHeaderKey>();
for (const key of BOM_HEADER_KEYS)
  for (const alias of BOM_HEADER_ALIASES[key]) aliasToAnchor.set(normalizeCell(alias), key);

/**
 * Locate the header row: the sampled row matching the most distinct anchors. A
 * valid BOM must expose both MPN and quantity, so a partial match is rejected.
 */
const findHeaderRow = (rows: string[][]): HeaderRowResult => {
  let best: { rowIndex: number; hasMpn: boolean; hasQty: boolean; score: number } | null = null;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const anchors = new Set<BomHeaderKey>();
    for (const cell of rows[rowIndex] ?? []) {
      const anchor = aliasToAnchor.get(normalizeCell(cell));
      if (anchor) anchors.add(anchor);
    }
    if (anchors.size === 0) continue;
    if (!best || anchors.size > best.score)
      best = {
        rowIndex,
        hasMpn: anchors.has('mpn'),
        hasQty: anchors.has('quantity'),
        score: anchors.size,
      };
  }

  if (!best) return { success: false, error: 'Not a BOM document: no header row found.' };
  if (!best.hasMpn && !best.hasQty)
    return { success: false, error: 'No MPN or Qty column found.' };
  if (!best.hasMpn) return { success: false, error: 'No MPN column found.' };
  if (!best.hasQty) return { success: false, error: 'No Qty column found.' };

  return { success: true, headerRow: best.rowIndex };
};

/** Map each label in the header row to its column index (raw, pre-AI cleanup). */
const buildHeaderIndexMap = (headerRow: string[]): HeaderIndexMap => {
  const map: HeaderIndexMap = {};
  headerRow.forEach((cell, index) => {
    const name = String(cell ?? '')
      .replace(/\u00a0/g, ' ')
      .trim();
    map[name] = index;
  });
  return map;
};

/** Ask the model to keep only the real BOM columns from the raw header map. */
const detectBomColumns = async (headerIndexMap: HeaderIndexMap): Promise<HeaderIndexMap> => {
  const raw = await converse(
    { system: HEADER_DETECTION_PROMPT, content: [{ text: JSON.stringify(headerIndexMap) }] },
    { maxTokens: BOM_DETECT_MAX_TOKENS },
  );
  return JSON.parse(raw) as HeaderIndexMap;
};

/** Project the data rows onto the detected columns, dropping fully-empty rows. */
const rowsToBom = (rows: string[][], columns: HeaderIndexMap, headerRow: number): BomRow[] => {
  const maxColumnIndex = Math.max(...Object.values(columns));

  return rows
    .slice(headerRow + 1)
    .filter((row) => row.length > maxColumnIndex)
    .map((row) => {
      const entry: BomRow = {};
      for (const [header, columnIndex] of Object.entries(columns)) {
        const value = row[columnIndex];
        entry[header] = value !== undefined && value.trim() !== '' ? value.trim() : null;
      }
      return entry;
    })
    .filter((entry) => Object.values(entry).some((value) => value !== null));
};

/**
 * Turn an uploaded .csv/.xlsx BOM into structured rows: sample the top rows,
 * locate the header, let the model pick the real columns, then project the data.
 */
export const extractBom = async (file: UploadedFile): Promise<BomRow[]> => {
  const csv = await fileToCsv(file);
  if (!csv.trim()) throw createError(422, `File "${file.originalName}" is empty`);

  const rows = csv
    .trim()
    .split(/\r?\n/)
    .slice(0, BOM_DETECT_SAMPLE_RECORDS)
    .map((row) => row.split(','));

  const headerResult = findHeaderRow(rows);
  if (!headerResult.success) throw createError(422, headerResult.error);

  const headerIndexMap = buildHeaderIndexMap(rows[headerResult.headerRow] ?? []);
  const bomColumns = await detectBomColumns(headerIndexMap);

  const result = rowsToBom(rows, bomColumns, headerResult.headerRow);

  return result;
};
