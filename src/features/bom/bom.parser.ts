import { extname } from 'node:path';
import ExcelJS from 'exceljs';
import createError from 'http-errors';
import {
  BOM_HEADER_SEARCH_LIMIT,
  BOM_ITEM_NAME_TOKENS,
  BOM_MPN_NUMBER_TOKENS,
  BOM_MPN_STANDALONE_TOKENS,
  BOM_QUANTITY_TOKENS,
  type BomHeaderKey,
  type BomType,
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

  // Every row is as wide as the sheet so cell positions (and thus column indices) stay
  // aligned across rows. Only the cells that exist are read and the rest stay blank: asking
  // ExcelJS for a missing cell builds a styled cell object, which on a sheet formatted far past
  // its data cost seconds per file.
  const width = sheet.columnCount;
  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    const cells = new Array<string>(width).fill('');
    row.eachCell((cell, col) => {
      if (col <= width) cells[col - 1] = cellText(cell);
    });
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

/**
 * Split a header cell into lowercase alphanumeric tokens. Splitting on any
 * non-alphanumeric run means case, punctuation, trailing dots and stray spaces can't
 * affect matching — "Manufacturer part no." and "MFR_PART#" tokenize the same way.
 * Two folds first: camelCase is broken up ("PartNumber" -> "Part Number") and '#' is
 * treated as the word "number" ("part #" -> "part number"), so both keep their signal.
 */
const tokenizeHeader = (value: unknown): string[] =>
  String(value ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2') // camelCase boundary -> space
    .toLowerCase()
    .replace(/#/g, ' number ')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

// A single glued token that already spells an MPN header ("partnumber", "partno",
// "mpn", "pn") — the case tokenizing can't split because there's no separator.
const GLUED_MPN = /^(mpn|pn|part(number|no|num|nbr|id))$/;

// The same for an item-name header written as one word ("itemname", "materialname").
const GLUED_ITEM_NAME = new RegExp(`^(${BOM_ITEM_NAME_TOKENS.join('|')})name$`);

/**
 * Classify a header cell as an anchor column (MPN / item name / quantity) from its tokens,
 * or `undefined`. Keyword rules, not a fixed alias list, so unseen phrasings still match:
 *   quantity — any QUANTITY token (qty / quantity / count / units / ...)
 *   mpn      — a standalone token (mpn / pn / p n / p/n); a single glued token
 *              (partnumber / partno / ...); or a 'part' token WITH a number token
 *              (number / no / #->number / num / id). The maker qualifier
 *              (manufacturer / mfr / vendor / ...) is optional, so it isn't in the rule.
 *   itemName — just "Name"; a 'name' token WITH an item token (item / material /
 *              product); or one glued token spelling them ("itemname"). Nothing wider, so
 *              "Manufacturer Name" is not taken for the item.
 * MPN is checked first: it's the more specific rule (a 'part' + number pairing), so it
 * can't be shadowed by a stray quantity-looking token, and "Part Number" is never read as a
 * name. Item name comes next, ahead of quantity, for the same reason.
 */
const classifyHeaderCell = (cell: string): BomHeaderKey | undefined => {
  const tokens = tokenizeHeader(cell);
  if (tokens.length === 0) return undefined;
  const set = new Set(tokens);

  const isMpn =
    BOM_MPN_STANDALONE_TOKENS.some((t) => set.has(t)) ||
    GLUED_MPN.test(tokens.join('')) ||
    (set.has('part') && BOM_MPN_NUMBER_TOKENS.some((t) => set.has(t)));
  if (isMpn) return 'mpn';

  const isItemName =
    (tokens.length === 1 && tokens[0] === 'name') ||
    (set.has('name') && BOM_ITEM_NAME_TOKENS.some((t) => set.has(t))) ||
    GLUED_ITEM_NAME.test(tokens.join(''));
  if (isItemName) return 'itemName';

  if (BOM_QUANTITY_TOKENS.some((t) => set.has(t))) return 'quantity';
  return undefined;
};

/**
 * The same classification, for a caller holding an already-extracted BOM: `extracted_bom` rows
 * are keyed by the file's own header text, so reading one back means asking again which key is
 * the MPN, the item name and the quantity. Exported rather than copied so the two can never
 * disagree.
 */
export const classifyBomHeader = (header: string): BomHeaderKey | undefined =>
  classifyHeaderCell(header);

/**
 * The column that identifies a line, per kind of BOM: an electrical or mechanical BOM is
 * ordered by part number, so it needs an MPN; Other Materials (consumables, cables, packaging)
 * has none and is identified by its item name. `label` is how the column is named back to the
 * user when it is missing.
 */
const IDENTIFIER_BY_BOM_TYPE: Record<BomType, { key: BomHeaderKey; label: string }> = {
  electrical: { key: 'mpn', label: 'MPN' },
  mechanical: { key: 'mpn', label: 'MPN' },
  other: { key: 'itemName', label: 'Item Name' },
};

/**
 * Locate the header row: the FIRST row that exposes BOTH anchor columns — the kind of BOM's
 * identifier (MPN, or item name for Other Materials) and the quantity. A BOM must have both,
 * so the first row that has them is the header; earlier rows (titles, notes, blank rows) are
 * skipped. Only the first BOM_HEADER_SEARCH_LIMIT rows are scanned — a real header is always
 * near the top, and this bounds the cost on a large non-BOM file. If no such row exists, we
 * report which anchor was missing.
 */
const findHeaderRow = (
  rows: string[][],
  filename: string,
  bomType: BomType,
): HeaderRowResult => {
  const identifier = IDENTIFIER_BY_BOM_TYPE[bomType];
  let sawIdentifier = false;
  let sawQty = false;

  const limit = Math.min(rows.length, BOM_HEADER_SEARCH_LIMIT);
  for (let rowIndex = 0; rowIndex < limit; rowIndex++) {
    const anchors = new Set<BomHeaderKey>();
    for (const cell of rows[rowIndex] ?? []) {
      const anchor = classifyHeaderCell(cell);
      if (anchor) anchors.add(anchor);
    }

    // A header must carry both anchors; the first one that does wins.
    if (anchors.has(identifier.key) && anchors.has('quantity')) {
      return { success: true, headerRow: rowIndex };
    }

    // Track partial hits so a miss can name the specific missing column.
    if (anchors.has(identifier.key)) sawIdentifier = true;
    if (anchors.has('quantity')) sawQty = true;
  }

  if (!sawIdentifier && !sawQty)
    return { success: false, error: `Invalid BOM file "${filename}": header not found.` };
  if (!sawIdentifier)
    return {
      success: false,
      error: `Invalid BOM file "${filename}": no ${identifier.label} column found.`,
    };
  if (!sawQty)
    return {
      success: false,
      error: `Invalid BOM file "${filename}": no Qty column found.`,
    };
  return {
    success: false,
    error: `Invalid BOM file "${filename}": ${identifier.label} and Qty are not in the same row.`,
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
 * `bomType` decides which column the header must identify lines by — see
 * IDENTIFIER_BY_BOM_TYPE.
 */
export const extractBom = async (
  file: UploadedFile,
  bomType: BomType,
): Promise<BomRow[]> => {
  const rows = await fileToRows(file);
  if (rows.every((row) => row.every((cell) => cell.trim() === ''))) {
    throw createError(422, `File "${file.originalName}" is empty`);
  }

  const headerResult = findHeaderRow(rows, file.originalName, bomType);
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
