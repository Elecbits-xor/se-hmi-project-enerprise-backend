import { extname } from 'node:path';
import ExcelJS from 'exceljs';
import createError from 'http-errors';
import {
  PNP_DESIGNATOR_TOKENS,
  PNP_HEADER_KEYS,
  PNP_HEADER_SEARCH_LIMIT,
  PNP_LAYER_TOKENS,
  PNP_ROTATION_TOKENS,
  type PnpHeaderKey,
} from '../../shared/constants/constants.js';
import type { UploadedFile } from '../uploads/upload.types.js';
import type { HeaderRowResult, PnpColumn, PnpRow } from './pnp.types.js';

// --- File -> grid of cells -------------------------------------------------

/**
 * Parse CSV text into a grid of cells (RFC-4180: a quoted field may contain
 * commas, escaped quotes `""`, and newlines). A naive `split(',')` is wrong here
 * because P&P cells can contain commas (e.g. a value/comment field), which would
 * shift every column after them and misalign the whole table.
 */
const parseCsv = (text: string): string[][] => {
  // Strip a leading UTF-8 BOM — Excel-exported CSVs often carry one, and it would
  // otherwise corrupt (and break token matching on) the first header cell.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"')
          i++; // escaped quote -> literal "
        else {
          quoted = false;
          continue;
        }
      }
      field += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') field += c; // ignore CR; CRLF is handled at \n
  }
  // Flush the last field/row unless the file ended exactly on a newline.
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
};

/**
 * A cell's text, guarded. ExcelJS's `.text` getter calls `.toString()` on the cell
 * value and THROWS on a merged cell whose master is empty — common when a sheet has
 * a banner/title/logo merged across columns above the table. We treat any such cell
 * as blank rather than letting one decorative cell fail the whole upload.
 */
const cellText = (cell: ExcelJS.Cell): string => {
  try {
    return cell.text ?? '';
  } catch {
    return '';
  }
};

/** Read the first worksheet of an .xlsx into a rectangular grid of cell text. */
const xlsxToRows = async (buffer: Buffer, filename: string): Promise<string[][]> => {
  const workbook = new ExcelJS.Workbook();
  // A `.xlsx` extension doesn't guarantee valid content — the file may be corrupt,
  // truncated, password-protected, or just a renamed non-spreadsheet. ExcelJS
  // throws a bare (statusless) error in that case, which would surface as a 500;
  // translate it to a clear 422 instead.
  try {
    await workbook.xlsx.load(
      buffer as unknown as Parameters<typeof workbook.xlsx.load>[0],
    );
  } catch {
    throw createError(
      422,
      `Invalid Excel file "${filename}": it may be corrupt, password-protected, or not a spreadsheet.`,
    );
  }
  const sheet = workbook.worksheets[0];
  if (!sheet)
    throw createError(422, `Invalid Excel file "${filename}": no worksheets found.`);

  // Read every column up to the sheet width so cell positions (and thus column
  // indices) stay aligned across rows, including empty cells.
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const cells: string[] = [];
    for (let col = 1; col <= sheet.columnCount; col++) {
      cells.push(cellText(row.getCell(col)));
    }
    rows.push(cells);
  });
  return rows;
};

/** Dispatch by extension to a grid of cells. */
const fileToRows = async (file: UploadedFile): Promise<string[][]> => {
  const ext = extname(file.originalName).toLowerCase();
  if (ext === '.csv') return parseCsv(file.buffer.toString('utf8'));
  if (ext === '.xlsx') return xlsxToRows(file.buffer, file.originalName);
  throw createError(
    400,
    `Unsupported P&P file type for "${file.originalName}" (use .csv or .xlsx)`,
  );
};

// --- Header detection ------------------------------------------------------

/**
 * Split a header cell into lowercase alphanumeric tokens. Splitting on any
 * non-alphanumeric run means case, punctuation, trailing dots and stray spaces can't
 * affect matching — "Center-X (mm)" and "CENTER_X" tokenize the same way. Two folds
 * first: camelCase is broken up ("CenterX" -> "Center X") and '#' is treated as the
 * word "number", so both keep their signal.
 */
const tokenizeHeader = (value: unknown): string[] =>
  String(value ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2') // camelCase boundary -> space
    .toLowerCase()
    .replace(/#/g, ' number ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Human labels for the anchor keys, used only to name missing columns in errors. */
const HEADER_LABELS: Record<PnpHeaderKey, string> = {
  designator: 'Designator',
  centerX: 'Center X',
  centerY: 'Center Y',
  rotation: 'Rotation',
  layer: 'Layer',
};

/**
 * Classify a header cell as one of the five anchor columns from its tokens, or
 * `undefined`. Keyword rules, not a fixed alias list, so unseen phrasings still match:
 *   centerX / centerY — an ISOLATED axis token ('x' / 'y'); a position qualifier
 *                       (center / mid / pos / ref) is optional, so it isn't in the rule.
 *   rotation          — any ROTATION token (rotation / rot / angle / ...)
 *   layer             — any LAYER token (layer / side)
 *   designator        — any DESIGNATOR token (designator / refdes / reference / ref / ...)
 * The axis columns are checked FIRST: a qualifier that doubles as a designator word
 * ("Ref X") must resolve to the coordinate, not the designator.
 */
const classifyHeaderCell = (cell: string): PnpHeaderKey | undefined => {
  const tokens = tokenizeHeader(cell);
  if (tokens.length === 0) return undefined;
  const set = new Set(tokens);

  const hasX = set.has('x');
  const hasY = set.has('y');
  if (hasX && !hasY) return 'centerX';
  if (hasY && !hasX) return 'centerY';

  if (PNP_ROTATION_TOKENS.some((t) => set.has(t))) return 'rotation';
  if (PNP_LAYER_TOKENS.some((t) => set.has(t))) return 'layer';
  if (PNP_DESIGNATOR_TOKENS.some((t) => set.has(t))) return 'designator';
  return undefined;
};

/**
 * Locate the header row: the FIRST row that exposes ALL FIVE anchor columns
 * (designator, center X, center Y, rotation, layer). A P&P file must have all of them,
 * so the first row that does is the header; earlier rows (titles, notes, blank rows)
 * are skipped. Only the first PNP_HEADER_SEARCH_LIMIT rows are scanned — a real header
 * is always near the top, and this bounds the cost on a large non-P&P file. If no such
 * row exists, we report which columns were missing.
 */
const findHeaderRow = (rows: string[][], filename: string): HeaderRowResult => {
  const seenAnywhere = new Set<PnpHeaderKey>();

  const limit = Math.min(rows.length, PNP_HEADER_SEARCH_LIMIT);
  for (let rowIndex = 0; rowIndex < limit; rowIndex++) {
    const anchors = new Set<PnpHeaderKey>();
    for (const cell of rows[rowIndex] ?? []) {
      const anchor = classifyHeaderCell(cell);
      if (anchor) anchors.add(anchor);
    }

    // A header must carry all five anchors; the first row that does wins.
    if (PNP_HEADER_KEYS.every((key) => anchors.has(key))) {
      return { success: true, headerRow: rowIndex };
    }

    // Track partial hits so a miss can name the specific missing column(s).
    for (const anchor of anchors) seenAnywhere.add(anchor);
  }

  const missing = PNP_HEADER_KEYS.filter((key) => !seenAnywhere.has(key));
  if (missing.length === PNP_HEADER_KEYS.length) {
    return { success: false, error: `Invalid P&P file "${filename}": header not found.` };
  }
  if (missing.length > 0) {
    const names = missing.map((key) => HEADER_LABELS[key]).join(', ');
    return {
      success: false,
      error: `Invalid P&P file "${filename}": no ${names} column${missing.length > 1 ? 's' : ''} found.`,
    };
  }
  // Every anchor appeared somewhere, but never all in one row.
  return {
    success: false,
    error: `Invalid P&P file "${filename}": the required columns are not all in the same row.`,
  };
};

// --- Column mapping + projection -------------------------------------------

/**
 * Build the ordered list of real columns from the header row. A column's index is
 * its position in the row (the grid preserves leading/middle/trailing blanks), so
 * every labelled column is kept and repeated labels are disambiguated. Columns
 * with a blank header (spacers/junk) are dropped — there's no key to store them
 * under, and their data has no meaning without a label.
 */
const buildColumns = (headerRow: string[]): PnpColumn[] => {
  const columns: PnpColumn[] = [];
  const seen = new Map<string, number>();
  headerRow.forEach((cell, index) => {
    const name = cell.replace(/\s+/g, ' ').trim();
    if (!name) return;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    columns.push({ index, name: count === 1 ? name : `${name} (${count})` });
  });
  return columns;
};

/**
 * Project every data row (header + 1 .. end of file) onto the detected columns.
 * Reads strictly by column index, so a short row yields null for its missing
 * trailing cells rather than being dropped; only a fully-empty row is discarded.
 * Unlike the BOM, P&P rows are NOT merged — each placement stays its own line.
 */
const projectRows = (
  rows: string[][],
  columns: PnpColumn[],
  headerRow: number,
): PnpRow[] =>
  rows
    .slice(headerRow + 1)
    .map((row) => {
      const entry: PnpRow = {};
      for (const { index, name } of columns) {
        const value = row[index];
        entry[name] = value !== undefined && value.trim() !== '' ? value.trim() : null;
      }
      return entry;
    })
    .filter((entry) => Object.values(entry).some((value) => value !== null));

/**
 * Turn an uploaded .csv/.xlsx Pick & Place file into structured rows: parse to a grid,
 * find the header, then project ALL data rows onto the header's columns. Fully
 * deterministic; no merging (each placement stays its own row).
 */
export const extractPnp = async (file: UploadedFile): Promise<PnpRow[]> => {
  const rows = await fileToRows(file);
  if (rows.every((row) => row.every((cell) => cell.trim() === ''))) {
    throw createError(422, `File "${file.originalName}" is empty`);
  }

  const headerResult = findHeaderRow(rows, file.originalName);
  if (!headerResult.success) throw createError(422, headerResult.error);

  const columns = buildColumns(rows[headerResult.headerRow] ?? []);
  const pnp = projectRows(rows, columns, headerResult.headerRow);

  // A header with no placements below it isn't a usable P&P file — reject rather than
  // storing an empty extraction.
  if (pnp.length === 0) {
    throw createError(422, `File "${file.originalName}" has no placement rows`);
  }

  return pnp;
};
