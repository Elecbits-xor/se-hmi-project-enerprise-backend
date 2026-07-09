import { extname } from 'node:path';
import ExcelJS from 'exceljs';
import createError from 'http-errors';
import {
  BOM_HEADER_ALIASES,
  BOM_HEADER_KEYS,
  BOM_HEADER_SEARCH_LIMIT,
  type BomHeaderKey,
} from '../../shared/constants/constants.js';
import type { UploadedFile } from '../uploads/upload.types.js';
import type { BomColumn, BomRow, HeaderRowResult } from './bom.types.js';

// --- File -> grid of cells -------------------------------------------------

/**
 * Parse CSV text into a grid of cells (RFC-4180: a quoted field may contain
 * commas, escaped quotes `""`, and newlines). A naive `split(',')` is wrong here
 * because BOM cells routinely contain commas (e.g. `Cap, 10uF, 25V`), which would
 * shift every column after them and misalign the whole table.
 */
const parseCsv = (text: string): string[][] => {
  // Strip a leading UTF-8 BOM — Excel-exported CSVs often carry one, and it would
  // otherwise corrupt (and break alias matching on) the first header cell.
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
    `Unsupported BOM file type for "${file.originalName}" (use .csv or .xlsx)`,
  );
};

// --- Header detection ------------------------------------------------------

/** Normalise a cell so labels compare regardless of case/spacing/punctuation. */
const normalizeCell = (value: unknown): string =>
  String(value ?? '')
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/[._#:]+$/g, '')
    .replace(/[_\-\/]+/g, ' ')
    .replace(/\s+/g, ' ') // \s also folds non-breaking spaces (U+00A0) to a space
    .trim();

// Built once: normalised alias -> the anchor column it identifies.
const aliasToAnchor = new Map<string, BomHeaderKey>();
for (const key of BOM_HEADER_KEYS)
  for (const alias of BOM_HEADER_ALIASES[key])
    aliasToAnchor.set(normalizeCell(alias), key);

/**
 * Locate the header row: the FIRST row that exposes BOTH anchor columns (MPN and
 * quantity). A BOM must have both, so the first row that has them is the header;
 * earlier rows (titles, notes, blank rows) are skipped. Only the first
 * BOM_HEADER_SEARCH_LIMIT rows are scanned — a real header is always near the top,
 * and this bounds the cost on a large non-BOM file. If no such row exists, we
 * report which anchor was missing.
 */
const findHeaderRow = (rows: string[][], filename: string): HeaderRowResult => {
  let sawMpn = false;
  let sawQty = false;

  const limit = Math.min(rows.length, BOM_HEADER_SEARCH_LIMIT);
  for (let rowIndex = 0; rowIndex < limit; rowIndex++) {
    const anchors = new Set<BomHeaderKey>();
    for (const cell of rows[rowIndex] ?? []) {
      const anchor = aliasToAnchor.get(normalizeCell(cell));
      if (anchor) anchors.add(anchor);
    }

    // A header must carry both anchors; the first one that does wins.
    if (anchors.has('mpn') && anchors.has('quantity')) {
      return { success: true, headerRow: rowIndex };
    }

    // Track partial hits so a miss can name the specific missing column.
    if (anchors.has('mpn')) sawMpn = true;
    if (anchors.has('quantity')) sawQty = true;
  }

  if (!sawMpn && !sawQty)
    return { success: false, error: `Invalid BOM file "${filename}": header not found.` };
  if (!sawMpn)
    return {
      success: false,
      error: `Invalid BOM file "${filename}": no MPN column found.`,
    };
  if (!sawQty)
    return {
      success: false,
      error: `Invalid BOM file "${filename}": no Qty column found.`,
    };
  return {
    success: false,
    error: `Invalid BOM file "${filename}": MPN and Qty are not in the same row.`,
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
const buildColumns = (headerRow: string[]): BomColumn[] => {
  const columns: BomColumn[] = [];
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
 */
const projectRows = (
  rows: string[][],
  columns: BomColumn[],
  headerRow: number,
): BomRow[] =>
  rows
    .slice(headerRow + 1)
    .map((row) => {
      const entry: BomRow = {};
      for (const { index, name } of columns) {
        const value = row[index];
        entry[name] = value !== undefined && value.trim() !== '' ? value.trim() : null;
      }
      return entry;
    })
    .filter((entry) => Object.values(entry).some((value) => value !== null));

/**
 * Turn an uploaded .csv/.xlsx BOM into structured rows: parse to a grid, find the
 * header, then project ALL data rows onto the header's columns. Fully deterministic.
 */
export const extractBom = async (file: UploadedFile): Promise<BomRow[]> => {
  const rows = await fileToRows(file);
  if (rows.every((row) => row.every((cell) => cell.trim() === ''))) {
    throw createError(422, `File "${file.originalName}" is empty`);
  }

  const headerResult = findHeaderRow(rows, file.originalName);
  if (!headerResult.success) throw createError(422, headerResult.error);

  const columns = buildColumns(rows[headerResult.headerRow] ?? []);
  const bom = projectRows(rows, columns, headerResult.headerRow);

  // A header with no line items below it isn't a usable BOM — reject rather than
  // storing an empty extraction.
  if (bom.length === 0) {
    throw createError(422, `File "${file.originalName}" has no BOM line items`);
  }

  return bom;
};
