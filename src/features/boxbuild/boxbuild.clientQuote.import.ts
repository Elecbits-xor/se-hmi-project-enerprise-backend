import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import createError, { isHttpError } from 'http-errors';
import {
  CLIENT_QUOTE_MAX_COLUMNS,
  CLIENT_QUOTE_MAX_NRE,
  CLIENT_QUOTE_MAX_NRE_COLUMNS,
  CLIENT_QUOTE_MAX_NRE_NOTE,
  CLIENT_QUOTE_MAX_ROWS,
  clientQuoteDocumentSchema,
  type ClientQuoteDocument,
  type ClientQuoteImport,
} from './boxbuild.clientQuote.schema.js';

/**
 * Reads the quote table of a costing workbook — its "For Customer" sheet, or the sheet that
 * holds a "Cost element" or "Cost Heads" header — into a ClientQuoteDocument: the parse behind
 * POST …/client-quote/import, which stores nothing. A buffer in; the document and its warnings
 * out, or a 422 BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED with a short reason, whatever went wrong.
 *
 * The rules are the contract's (CONTRACT-CLIENT-QUOTE.md, "Excel import", with the NRE columns of
 * CONTRACT-CLIENT-QUOTE-NRE.md and the final workbook's header and NRE note), and mirror the
 * reference parser the golden documents were produced with — openpyxl with `data_only`. So a cell
 * is read as the workbook last calculated it: a formula's cached result, never the formula, which
 * means nothing in the file is evaluated and no external link in it is ever followed. And a
 * merged cell reads as empty everywhere but its top-left corner, as openpyxl reads it, where
 * ExcelJS would repeat the corner's value across the whole merge.
 *
 * The workbook is untrusted input, and this parse runs in a worker thread with its own memory cap
 * and deadline (boxbuild.clientQuote.import.runner.ts), which is what bounds what any workbook can
 * cost. The checks here make the workbooks that would hit those limits fail fast instead: the
 * archive is walked before ExcelJS opens it (`inspectArchive`), refusing a zip bomb and every
 * construct ExcelJS would expand into one object per cell past a budget.
 */

/** The largest workbook the import route accepts. The Schneider workbook is 1.4 MB. */
export const CLIENT_QUOTE_WORKBOOK_MAX_BYTES = 5 * 1024 * 1024;

// What the unpacked archive may hold. The Schneider workbook unpacks to 15 MB in 50 parts and
// 360,000 cells, and ExcelJS takes ~2.5 s and ~200 MB of heap to parse it. Bytes alone do not
// bound the parse — 30 MB of empty `<c/>` cells is 7.5 million cell objects — so the cells and the
// ranges ExcelJS expands are budgeted below, and the worker's heap cap catches the rest.
const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_PARTS = 1_000;
const MAX_CELLS = 1_500_000;
// ExcelJS builds a cell for every cell of a merged range, after checking the range against every
// earlier one on its sheet (quadratic: 2,000 ranges on a sheet take ~0.45 s, 20,000 ~50 s), and an
// entry for every cell of a named range other than a print area.
const MAX_MERGED_RANGES_PER_SHEET = 2_000;
const MAX_MERGED_RANGES = 10_000;
const MAX_MERGED_CELLS = 250_000;
const MAX_NAMED_CELLS = 1_000_000;

// Excel's grid. A reference past it cannot have come from Excel, and every walk below stops at it.
const MAX_SHEET_ROW = 1_048_576;
const MAX_SHEET_COLUMN = 16_384;

// Worksheet parts the import never reads, which ExcelJS skips rather than parses. Several expand a
// range into one object per cell (data validations, tables) or loop over a declared span (column
// definitions), so a whole-column dropdown, which costs seconds parsed, costs nothing skipped.
// Only the cells and the merges are read.
const SKIPPED_SHEET_NODES = [
  'sheetPr',
  'dimension',
  'sheetViews',
  'sheetFormatPr',
  'cols',
  'autoFilter',
  'rowBreaks',
  'hyperlinks',
  'pageMargins',
  'dataValidations',
  'pageSetup',
  'headerFooter',
  'printOptions',
  'picture',
  'drawing',
  'sheetProtection',
  'tableParts',
  'conditionalFormatting',
  'extLst',
];

// The sheet the table lives on, and the cells that mark its parts (contract rules 1, 3 and 5). The
// header reads "Cost element", or "Cost Heads" in the final workbook, in any case.
const FOR_CUSTOMER_SHEET = /^\s*for\s*customer\s*$/i;
const HEADER_LABEL = /^cost\s+(?:element|heads?)$/iu;
const REMARK_HEADERS = new Set(['remark', 'remarks']);
const NRE_HEADING = /^(one[\s-]*time\s+)?nre$/i;
// The row that closes the newer sheets ("COST PER UNIT"), as "Total cost" closed the older ones:
// the words, not part of longer ones — Python's `\bcost per unit\b`, whose word characters are
// any letter or digit, not ASCII's alone.
const COST_PER_UNIT = /(?<![\p{L}\p{N}_])cost per unit(?![\p{L}\p{N}_])/u;
// An exchange rate written across three cells beside the NRE heading: "1USD", 96, "INR".
const ONE_USD = /^1\s*USD$/iu;
const RATE = /^[\p{Nd}.]+$/u;
// Between the lines that make up the NRE note.
const NOTE_SEPARATOR = ' · ';

// A subtotal that differs from its rows by more than this is worth a second look (rule 7).
const SUM_TOLERANCE = 0.01;

const importFailed = (reason: string, cause?: unknown) =>
  createError(422, reason, {
    code: 'BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED',
    // Logged with the 422 (pino appends a cause to the message); never sent to the client.
    ...(cause === undefined ? {} : { cause }),
  });

const tooComplex = (detail: string) =>
  importFailed(`The workbook is too large or complex to import: ${detail}.`);

const outsideGrid = () =>
  importFailed(
    "The workbook could not be read: it refers to cells past Excel's last row or column.",
  );

const damaged = (cause?: unknown) =>
  importFailed('The workbook could not be read: the file is damaged.', cause);

const count = (value: number): string => value.toLocaleString('en-US');

// ── The parts ExcelJS would expand ──────────────────────────────────

// A start tag of interest and its attributes, quoted values included whole: an attribute value may
// hold a `>`, which must not end the tag early and hide the attributes after it. The name must end
// at whitespace, `/` or `>`, so a chart's `<c:chart>` is not taken for a cell. Neither the tag nor
// a quoted value in it reaches past the next `<`, which no attribute value may hold: so trying a
// tag costs at most the text up to the next `<`, and a part is read in time linear in its size,
// whatever it holds. Unbounded, a quote that never closes after `<c ` repeated (a 5 KB upload that
// unpacks to 3 MB) has the scan try again from every `<c`, and outlive the import's deadline.
const TAG = /<(row|c|col|mergeCell|comment)(?=[\s/>])((?:[^<>"']|"[^<"]*"|'[^<']*')*)>/g;
// A defined name's start tag, bounded the same way, read where `<definedName` begins (sticky).
const DEFINED_NAME_START = /<definedName(?=[\s/>])((?:[^<>"']|"[^<"]*"|'[^<']*')*)>/y;
const DEFINED_NAME_END = '</definedName>';
const attribute = (name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
const ATTR_R = attribute('r');
const ATTR_REF = attribute('ref');
const ATTR_MIN = attribute('min');
const ATTR_MAX = attribute('max');
const ATTR_NAME = attribute('name');
// The absolute references ExcelJS expands in a named range: `$A$1` or `$A$1:$B$2`.
const ABSOLUTE_RANGE = /\$([A-Za-z]+)\$(\d+)(?::\$([A-Za-z]+)\$(\d+))?/g;
const CELL_REFERENCE = /^\$?([A-Za-z]+)\$?(\d+)$/;
// Named ranges ExcelJS turns into page setup instead of expanding.
const PRINT_NAMES = new Set(['_xlnm.Print_Area', '_xlnm.Print_Titles']);
// Parts parsed as XML. Nothing else (images, binaries) is scanned.
const XML_PART = /\.(xml|rels|vml)$/i;

const XML_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

/** An attribute value or text as the XML parser reads it: its character references decoded, so a
 *  reference cannot be written in a form only the parser understands. */
const decodeXml = (value: string): string =>
  value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g,
    (entity, body: string) => {
      if (!body.startsWith('#')) return XML_ENTITIES[body] ?? entity;
      const code =
        body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    },
  );

const attributeOf = (attributes: string, pattern: RegExp): string | null => {
  const match = pattern.exec(attributes);
  return match ? decodeXml(match[1] ?? match[2] ?? '') : null;
};

/** A column's number from its letters, or null past the grid (or not letters at all). */
const columnNumber = (letters: string): number | null => {
  if (letters.length > 3) return null;
  let number = 0;
  for (const letter of letters.toUpperCase())
    number = number * 26 + letter.charCodeAt(0) - 64;
  return number >= 1 && number <= MAX_SHEET_COLUMN ? number : null;
};

/** A row's number from its digits, or null past the grid (or not plain digits: ExcelJS reads a
 *  row number with parseInt, which a `1e9` or `0x10` would not survive). */
const rowNumber = (digits: string): number | null => {
  if (!/^\d{1,7}$/.test(digits)) return null;
  const number = Number(digits);
  return number >= 1 && number <= MAX_SHEET_ROW ? number : null;
};

/** A cell reference (`A1`, `$A$1`) as (row, column), or null when it is not one inside the grid. */
const cellOf = (reference: string): { row: number; column: number } | null => {
  const match = CELL_REFERENCE.exec(reference.trim());
  if (!match) return null;
  const column = columnNumber(match[1] ?? '');
  const row = rowNumber(match[2] ?? '');
  return column !== null && row !== null ? { row, column } : null;
};

/** How many cells a range (`A1:C3`, or one cell) covers, or null when it reaches past the grid. */
const areaOf = (range: string): number | null => {
  const [first, last = first] = range.split(':');
  const from = cellOf(first ?? '');
  const to = cellOf(last ?? '');
  if (!from || !to) return null;
  return (Math.abs(to.row - from.row) + 1) * (Math.abs(to.column - from.column) + 1);
};

type Budget = {
  cells: number;
  mergedRanges: number;
  mergedCells: number;
  namedCells: number;
};

/**
 * Every defined name in `xml`: its attribute text, and its body — the text up to the next end tag,
 * which holds the ranges ExcelJS expands, comments and all. The end tag is found with `indexOf`,
 * and the search goes on after it: a lazy pattern would scan to the end of the part again from
 * every start tag that has no end tag after it, in time quadratic in a part of nothing else.
 */
const definedNamesOf = (xml: string): { attributes: string; body: string }[] => {
  const names: { attributes: string; body: string }[] = [];
  for (let at = xml.indexOf('<definedName'); at !== -1; ) {
    DEFINED_NAME_START.lastIndex = at;
    const start = DEFINED_NAME_START.exec(xml);
    if (!start) {
      at = xml.indexOf('<definedName', at + 1);
      continue;
    }
    const bodyStart = at + start[0].length;
    const end = xml.indexOf(DEFINED_NAME_END, bodyStart);
    // No end tag after this one, so none after any later one either.
    if (end === -1) break;
    names.push({ attributes: start[1] ?? '', body: xml.slice(bodyStart, end) });
    at = xml.indexOf('<definedName', end + DEFINED_NAME_END.length);
  }
  return names;
};

/**
 * Checks one XML part of the archive for what ExcelJS would build from it cell by cell: every cell
 * and row inside the grid, the cells counted, column definitions inside the grid, merged and named
 * ranges inside the grid and within their budgets. No .xlsx carries a document type declaration,
 * whose entities could hide any of it, so one is refused outright. The counts run across the
 * workbook in `budget`; merged ranges are counted per part as well, since ExcelJS checks each one
 * against the earlier ranges of its own sheet.
 */
const inspectXml = (xml: string, budget: Budget): void => {
  if (xml.includes('<!DOCTYPE')) throw damaged();
  let mergedRangesHere = 0;
  for (const [, tag, attributes = ''] of xml.matchAll(TAG)) {
    if (tag === 'c') {
      budget.cells += 1;
      if (budget.cells > MAX_CELLS)
        throw tooComplex(`it holds more than ${count(MAX_CELLS)} cells`);
      const reference = attributeOf(attributes, ATTR_R);
      if (reference !== null && !cellOf(reference)) throw outsideGrid();
    } else if (tag === 'row') {
      const number = attributeOf(attributes, ATTR_R);
      if (number !== null && rowNumber(number.trim()) === null) throw outsideGrid();
    } else if (tag === 'col') {
      for (const pattern of [ATTR_MIN, ATTR_MAX]) {
        const number = attributeOf(attributes, pattern);
        if (
          number !== null &&
          !(Number(number) >= 1 && Number(number) <= MAX_SHEET_COLUMN)
        ) {
          throw outsideGrid();
        }
      }
    } else if (tag === 'comment') {
      const reference = attributeOf(attributes, ATTR_REF);
      if (reference !== null && !cellOf(reference)) throw outsideGrid();
    } else {
      const area = areaOf(attributeOf(attributes, ATTR_REF) ?? '');
      if (area === null) throw outsideGrid();
      mergedRangesHere += 1;
      budget.mergedRanges += 1;
      budget.mergedCells += area;
      if (mergedRangesHere > MAX_MERGED_RANGES_PER_SHEET) {
        throw tooComplex(
          `a sheet has more than ${count(MAX_MERGED_RANGES_PER_SHEET)} merged ranges`,
        );
      }
      if (budget.mergedRanges > MAX_MERGED_RANGES) {
        throw tooComplex(`it has more than ${count(MAX_MERGED_RANGES)} merged ranges`);
      }
      if (budget.mergedCells > MAX_MERGED_CELLS) {
        throw tooComplex(
          `its merged ranges cover more than ${count(MAX_MERGED_CELLS)} cells`,
        );
      }
    }
  }
  for (const { attributes, body } of definedNamesOf(xml)) {
    const counted = !PRINT_NAMES.has(attributeOf(attributes, ATTR_NAME) ?? '');
    for (const [, fromColumn = '', fromRow = '', toColumn, toRow] of decodeXml(
      body,
    ).matchAll(ABSOLUTE_RANGE)) {
      const area = areaOf(
        toColumn === undefined
          ? `${fromColumn}${fromRow}`
          : `${fromColumn}${fromRow}:${toColumn}${toRow}`,
      );
      if (area === null) throw outsideGrid();
      if (counted) budget.namedCells += area;
    }
    if (budget.namedCells > MAX_NAMED_CELLS) {
      throw tooComplex(
        `its named ranges cover more than ${count(MAX_NAMED_CELLS)} cells`,
      );
    }
  }
};

// ── The archive ─────────────────────────────────────────────────────

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_CENTRAL_HEADER = 0x02014b50;
const ZIP_END_RECORD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/**
 * Refuses an archive before ExcelJS inflates it: not a zip, damaged, encrypted, spanned, unpacking
 * past MAX_UNPACKED_BYTES, or holding XML ExcelJS would expand past a budget (`inspectXml`).
 * ExcelJS (through JSZip) inflates every part whole and checks its size only afterwards, so a part
 * declaring 1 KB and inflating to gigabytes would exhaust the thread first. Every part is inflated
 * here with its declared size as the ceiling instead, and the declared sizes are capped in total.
 *
 * The end record is found as JSZip finds it (the last one in the file), and must sit exactly at
 * the end, after a central directory that ends exactly where it starts. That leaves no prepended
 * or interleaved bytes for the two readers to resolve differently: the parts checked here are the
 * parts ExcelJS reads.
 */
const inspectArchive = (buffer: Buffer): void => {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== ZIP_LOCAL_HEADER) {
    throw importFailed(
      'The file is not an .xlsx workbook. A password-protected workbook or an older .xls ' +
        'cannot be read: save it as an unprotected .xlsx and import it again.',
    );
  }

  const end = buffer.lastIndexOf(ZIP_END_RECORD);
  if (end < 0 || end + 22 > buffer.length) throw damaged();
  const parts = buffer.readUInt16LE(end + 10);
  const directoryStart = buffer.readUInt32LE(end + 16);
  if (
    buffer.readUInt16LE(end + 4) !== 0 ||
    buffer.readUInt16LE(end + 6) !== 0 ||
    buffer.readUInt16LE(end + 8) !== parts ||
    end + 22 + buffer.readUInt16LE(end + 20) !== buffer.length ||
    directoryStart + buffer.readUInt32LE(end + 12) !== end
  ) {
    throw damaged();
  }
  if (parts === 0 || parts > MAX_ARCHIVE_PARTS) throw damaged();

  const budget: Budget = { cells: 0, mergedRanges: 0, mergedCells: 0, namedCells: 0 };
  let unpacked = 0;
  let at = directoryStart;
  for (let part = 0; part < parts; part += 1) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== ZIP_CENTRAL_HEADER) throw damaged();
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const packedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    if (flags & 0x1) throw importFailed('The workbook is encrypted and cannot be read.');
    // Stored and deflated are the only methods an xlsx uses, and the only ones JSZip reads.
    if (method !== 0 && method !== 8) throw damaged();

    unpacked += size;
    if (unpacked > MAX_UNPACKED_BYTES) {
      throw importFailed(
        `The workbook is too large: it unpacks to more than ${MAX_UNPACKED_BYTES / 1024 / 1024} MB.`,
      );
    }
    if (local + 30 > directoryStart || buffer.readUInt32LE(local) !== ZIP_LOCAL_HEADER) {
      throw damaged();
    }
    // The data follows the local header's own name and extra field, as JSZip reads it.
    const dataStart =
      local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    if (dataStart + packedSize > directoryStart) throw damaged();
    const data = buffer.subarray(dataStart, dataStart + packedSize);
    let contents: Buffer;
    try {
      contents =
        method === 0
          ? data
          : inflateRawSync(data, { maxOutputLength: Math.max(size, 1) });
    } catch (err) {
      throw damaged(err);
    }
    if (contents.length !== size) throw damaged();
    if (XML_PART.test(buffer.toString('latin1', at + 46, at + 46 + nameLength))) {
      // Latin-1 reads every byte as one character: enough for the ASCII markup checked, and it
      // cannot fail on a byte sequence the way a UTF-8 decode would.
      inspectXml(contents.toString('latin1'), budget);
    }

    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  // JSZip reads directory entries for as long as their signature runs, not as many as the end
  // record counts: an entry past the count would be read there and never checked here.
  if (at !== end) throw damaged();
};

const loadWorkbook = async (buffer: Buffer): Promise<ExcelJS.Workbook> => {
  inspectArchive(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(
      buffer as unknown as Parameters<typeof workbook.xlsx.load>[0],
      {
        ignoreNodes: SKIPPED_SHEET_NODES,
      },
    );
  } catch (err) {
    throw importFailed(
      'The workbook could not be read: it may be damaged or not an Excel workbook.',
      err,
    );
  }
  return workbook;
};

// ── Cells ───────────────────────────────────────────────────────────

/** A cell as the workbook last calculated it — openpyxl's `data_only` value. */
type Scalar = number | string | boolean | Date | null;

/** A cell's value or a formula's result, as one of the scalars above. Formula cells arrive here
 *  as their result (`scalarOfCell`), never as a formula object. */
const scalarOf = (value: ExcelJS.CellValue | undefined): Scalar => {
  if (value === null || value === undefined) return null;
  if (
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    value instanceof Date
  ) {
    return value;
  }
  if ('richText' in value) return value.richText.map((run) => run.text).join('');
  if ('error' in value) return value.error;
  // A hyperlink reads as its text, which ExcelJS may hold as rich text.
  if ('text' in value) return scalarOf(value.text as ExcelJS.CellValue);
  return null;
};

/**
 * A cell as a scalar. A merged cell other than the merge's top-left corner reads as empty, as
 * openpyxl reads it. A formula reads as its cached result, and one never calculated as empty —
 * taken from `cell.result`, because `cell.value` copies the formula without a result that is
 * falsy: a SUMIFS cached as 0 would read as never calculated.
 */
const scalarOfCell = (cell: ExcelJS.Cell): Scalar => {
  if (cell.type === ExcelJS.ValueType.Merge) return null;
  if (cell.type === ExcelJS.ValueType.Formula) {
    return scalarOf(cell.result as ExcelJS.CellValue | undefined);
  }
  return scalarOf(cell.value);
};

/** The cell at (row, column) as a scalar, never created: asking ExcelJS for a missing cell builds
 *  one, which on a sheet formatted far past its data is slow. */
const valueAt = (sheet: ExcelJS.Worksheet, row: number, column: number): Scalar => {
  const cell = sheet.findRow(row)?.findCell(column);
  return cell ? scalarOfCell(cell) : null;
};

/** Python's `str()` of a value, for the few non-text values a label or remark cell can hold. A
 *  date-formatted number past the range a Date holds reads as empty rather than as an error. */
const display = (value: Exclude<Scalar, null>): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? ''
      : value.toISOString().slice(0, 19).replace('T', ' ');
  }
  return String(value);
};

/** A cell's text with every run of whitespace, line breaks included, collapsed to one space. */
const text = (value: Scalar): string =>
  value === null ? '' : display(value).replace(/\s+/g, ' ').trim();

/** A cell's number, or null: text, a blank, an error, a date or a non-finite value is not one. */
const num = (value: Scalar): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** A key from a label, unique in `used`: its slug, then `-2`, `-3`… as the reference does. */
const keyOf = (label: string, used: Set<string>): string => {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'row';
  // Keys are bounded to 60 characters; a longer slug is cut, leaving room for the suffix.
  const fit = (suffix: string) =>
    `${slug.slice(0, 60 - suffix.length).replace(/-+$/, '')}${suffix}`;
  let candidate = fit('');
  for (let n = 2; used.has(candidate); n += 1) candidate = fit(`-${n}`);
  used.add(candidate);
  return candidate;
};

/** At most `max` UTF-16 units of `value`, never ending on half of a surrogate pair, with any
 *  unpaired surrogate replaced: the result is text Postgres will store. */
const clip = (value: string, max: number): string => {
  const cut =
    value.length > max ? value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : value;
  return cut.replace(/\p{Cs}/gu, '�');
};

// ── The table ───────────────────────────────────────────────────────

/** Refuses a sheet whose rows run past Excel's grid before anything walks it: ExcelJS keeps rows
 *  in an array as long as the largest row number, which every walk below would visit. */
const assertWithinGrid = (sheet: ExcelJS.Worksheet): void => {
  if (sheet.rowCount > MAX_SHEET_ROW) throw outsideGrid();
};

type Header = { row: number; column: number; label: string };

/** The first cell reading "Cost element" or "Cost Heads", row by row, left to right (rule 2), and
 *  its text. Every existing cell is visited at most once; ExcelJS offers no early exit, so a
 *  found header just skips the rest. */
const findHeader = (sheet: ExcelJS.Worksheet): Header | null => {
  assertWithinGrid(sheet);
  let header: Header | null = null;
  sheet.eachRow((row, rowNumber) => {
    if (header) return;
    row.eachCell((cell, column) => {
      if (header) return;
      const label = text(scalarOfCell(cell));
      if (HEADER_LABEL.test(label)) header = { row: rowNumber, column, label };
    });
  });
  return header;
};

/** The sheet holding the table, and its header cell (rules 1 and 2): the sheet named "For
 *  Customer", which must hold the header, else the first sheet that holds one. */
const findTable = (workbook: ExcelJS.Workbook) => {
  const named = workbook.worksheets.find((sheet) => FOR_CUSTOMER_SHEET.test(sheet.name));
  if (named) {
    const header = findHeader(named);
    if (!header) {
      throw importFailed(
        `The "${named.name}" sheet has no "Cost element" or "Cost Heads" header.`,
      );
    }
    return { sheet: named, header };
  }
  for (const sheet of workbook.worksheets) {
    const header = findHeader(sheet);
    if (header) return { sheet, header };
  }
  throw importFailed(
    'No quote table found: no sheet is named "For Customer", and none has a "Cost element" ' +
      'or "Cost Heads" header.',
  );
};

type Column = ClientQuoteDocument['columns'][number] & { at: number };
type Row = ClientQuoteDocument['rows'][number];
type NreItem = ClientQuoteDocument['nre'][number];
/** The NRE block: its column headings, the note beside its heading, and its items. */
type NreBlock = { columns: string[]; note: string; items: NreItem[] };

/** Money for a warning: two decimals, as the table shows it. */
const money = (value: number): string => value.toFixed(2);

/**
 * The warnings of rule 7: a subtotal or total that disagrees with the rows above it, and a column
 * with no figure in any row. A subtotal is checked against a running total, which restarts from
 * each subtotal's own figures: "Total cost" is "Material cost" plus the rows after it. A row with
 * no figure at all (an unpriced "Margin") is skipped, and so is a subtotal cell left blank: it
 * states nothing to disagree with.
 */
const warningsOf = (columns: Column[], rows: Row[]): string[] => {
  const warnings: string[] = [];
  let running = columns.map(() => 0);
  for (const row of rows) {
    if (row.values.every((value) => value === null)) continue;
    if (row.kind === 'item') {
      running = running.map((sum, index) => sum + (row.values[index] ?? 0));
      continue;
    }
    row.values.forEach((stated, index) => {
      const sum = running[index] ?? 0;
      if (stated !== null && Math.abs(stated - sum) > SUM_TOLERANCE) {
        warnings.push(
          `"${row.label}" for ${columns[index]?.label}: the sheet shows ${money(stated)}, ` +
            `but the rows above it add up to ${money(sum)}.`,
        );
      }
    });
    running = running.map((sum, index) => row.values[index] ?? sum);
  }
  columns.forEach((column, index) => {
    if (rows.every((row) => row.values[index] === null)) {
      warnings.push(`"${column.label}" has no figure in any row.`);
    }
  });
  return warnings;
};

/** The same check for the NRE block (NRE addendum, rule 4): a total row that disagrees with the
 *  items above it in any column, the running sum restarting from each total's own figures. */
const nreWarningsOf = ({ columns, items }: NreBlock): string[] => {
  const warnings: string[] = [];
  let running = columns.map(() => 0);
  for (const item of items) {
    const values = item.values ?? [];
    if (item.kind !== 'total') {
      running = running.map((sum, index) => sum + (values[index] ?? 0));
      continue;
    }
    values.forEach((stated, index) => {
      const sum = running[index] ?? 0;
      if (stated !== null && Math.abs(stated - sum) > SUM_TOLERANCE) {
        warnings.push(
          `NRE "${item.label}" for ${columns[index]}: the sheet shows ${money(stated)}, ` +
            `but the items above it add up to ${money(sum)}.`,
        );
      }
    });
    running = running.map((sum, index) => values[index] ?? sum);
  }
  return warnings;
};

/** The note beside the NRE heading, from its cells over no figure: an exchange rate written
 *  across three cells ("1USD", 96, "INR") reads "1 USD = 96 INR", anything else is the cells'
 *  texts joined with spaces. */
const nreNoteOf = (cells: Scalar[]): string => {
  const parts = cells.map(text);
  const [currency = '', rate = '', against = ''] = parts;
  return parts.length === 3 &&
    ONE_USD.test(currency) &&
    RATE.test(rate) &&
    against.toUpperCase() === 'INR'
    ? `1 USD = ${rate} INR`
    : parts.join(' ');
};

/**
 * Rule 5 with the NRE addendum's rules 2 and 3: the first NRE heading at or below `fromRow`, and
 * its items — the rows under it while their label holds something. The heading's cells are the
 * run of non-empty cells right of its label: a cell over a value in any item's row is a column
 * of figures, headed by its text, and the others are a note for the block. A heading with no such
 * column is the older layout: one INR column, in the cell right of the label. An item takes a
 * figure from each column (text there is no figure), its amount from the first, and the first
 * text where it has no figure as its note ("Not Included", "TBD"); one whose label starts with
 * "total" is the sheet's own total row. With no heading there is no NRE.
 *
 * The block's note is the lines in the label column between the table and the heading ("All NRE
 * is as per actuals"), then the heading's own note, joined with " · ". It is refused when longer
 * than a quote holds, rather than cut.
 */
const readNre = (
  sheet: ExcelJS.Worksheet,
  labelColumn: number,
  fromRow: number,
): NreBlock => {
  // The sheet's rows were checked against the grid, so the scan is at most its last row.
  const lastRow = Math.min(sheet.rowCount, MAX_SHEET_ROW);
  let heading = fromRow;
  // The lines on the way to the heading, kept only while they fit in a note: past that the note
  // is refused anyway, should a heading follow them.
  const lines: string[] = [];
  let linesLength = 0;
  for (; heading <= lastRow; heading += 1) {
    const label = text(valueAt(sheet, heading, labelColumn));
    if (NRE_HEADING.test(label)) break;
    if (label && linesLength <= CLIENT_QUOTE_MAX_NRE_NOTE) {
      linesLength += (lines.length > 0 ? NOTE_SEPARATOR.length : 0) + label.length;
      lines.push(label);
    }
  }
  if (heading > lastRow) return { columns: ['INR'], note: '', items: [] };

  const itemRows: { row: number; label: string }[] = [];
  for (let row = heading + 1; ; row += 1) {
    const label = text(valueAt(sheet, row, labelColumn));
    if (!label) break;
    if (itemRows.length === CLIENT_QUOTE_MAX_NRE) {
      throw importFailed(
        `The NRE block has more than ${CLIENT_QUOTE_MAX_NRE} items; a client quote holds at most ${CLIENT_QUOTE_MAX_NRE}.`,
      );
    }
    itemRows.push({ row, label });
  }

  const headingCells: number[] = [];
  for (
    let column = labelColumn + 1;
    column <= MAX_SHEET_COLUMN && text(valueAt(sheet, heading, column));
    column += 1
  ) {
    headingCells.push(column);
  }
  // Anything at all counts as a value here, a 0 or a lone space included: only an empty cell
  // leaves a heading cell out of the figures.
  const figureColumns = headingCells.filter((column) =>
    itemRows.some(({ row }) => {
      const value = valueAt(sheet, row, column);
      return value !== null && value !== '';
    }),
  );
  if (figureColumns.length > CLIENT_QUOTE_MAX_NRE_COLUMNS) {
    throw importFailed(
      `The NRE block has more than ${CLIENT_QUOTE_MAX_NRE_COLUMNS} columns of figures; a client quote holds at most ${CLIENT_QUOTE_MAX_NRE_COLUMNS}.`,
    );
  }
  const headingNote = nreNoteOf(
    headingCells
      .filter((column) => !figureColumns.includes(column))
      .map((column) => valueAt(sheet, heading, column)),
  );
  const note = [...lines, ...(headingNote ? [headingNote] : [])].join(NOTE_SEPARATOR);
  if (note.length > CLIENT_QUOTE_MAX_NRE_NOTE) {
    throw importFailed(
      `The NRE note is too long for a client quote: the lines between the table and the NRE ` +
        `heading, with the cells beside the heading, run past ${CLIENT_QUOTE_MAX_NRE_NOTE} ` +
        'characters. Shorten them and import the workbook again.',
    );
  }
  const columns =
    figureColumns.length > 0
      ? figureColumns.map((column) => text(valueAt(sheet, heading, column)))
      : ['INR'];
  const readColumns = figureColumns.length > 0 ? figureColumns : [labelColumn + 1];

  const items = itemRows.map(({ row, label }): NreItem => {
    const cells = readColumns.map((column) => valueAt(sheet, row, column));
    const values = cells.map(num);
    return {
      label,
      amount: values[0] ?? null,
      note:
        cells.map(text).find((shown, index) => values[index] === null && shown !== '') ??
        '',
      kind: label.toLowerCase().startsWith('total') ? 'total' : 'item',
      values,
    };
  });
  return { columns, note, items };
};

/** The table read from a loaded workbook (contract rules 1-6), and its warnings (rule 7). */
const readTable = (
  workbook: ExcelJS.Workbook,
  fileName: string,
  now: Date,
): ClientQuoteImport => {
  const { sheet, header } = findTable(workbook);
  const labelColumn = header.column;

  // Rule 3: the headers right of the header cell, up to a blank or the remarks column.
  const columns: Column[] = [];
  const usedColumnKeys = new Set<string>();
  let remarkColumn: number | null = null;
  for (let at = labelColumn + 1; at <= MAX_SHEET_COLUMN; at += 1) {
    const head = text(valueAt(sheet, header.row, at));
    if (!head) break;
    if (REMARK_HEADERS.has(head.toLowerCase())) {
      remarkColumn = at;
      break;
    }
    if (columns.length === CLIENT_QUOTE_MAX_COLUMNS) {
      throw importFailed(
        `The table has more than ${CLIENT_QUOTE_MAX_COLUMNS} columns; a client quote holds at most ${CLIENT_QUOTE_MAX_COLUMNS}.`,
      );
    }
    // A wrapped header exported by Google Sheets reads "10.1" Pro-face / Discounted".
    const label = head.replaceAll(' / ', ' ');
    columns.push({
      at,
      key: keyOf(label, usedColumnKeys),
      label,
      discounted: head.toLowerCase().includes('discount'),
    });
  }
  if (columns.length === 0) {
    throw importFailed(`The table has no columns to the right of "${header.label}".`);
  }

  // Rule 4: the rows under the header, while the label cell holds something.
  const rows: Row[] = [];
  const usedRowKeys = new Set<string>();
  let rowNumber = header.row + 1;
  for (; ; rowNumber += 1) {
    const label = text(valueAt(sheet, rowNumber, labelColumn));
    if (!label) break;
    if (rows.length === CLIENT_QUOTE_MAX_ROWS) {
      throw importFailed(
        `The table has more than ${CLIENT_QUOTE_MAX_ROWS} rows; a client quote holds at most ${CLIENT_QUOTE_MAX_ROWS}.`,
      );
    }
    const lower = label.toLowerCase();
    const kind: Row['kind'] =
      lower.startsWith('total') || COST_PER_UNIT.test(lower)
        ? 'total'
        : lower.startsWith('material cost') ||
            lower.includes('subtotal') ||
            lower.includes('sub-total')
          ? 'subtotal'
          : 'item';
    rows.push({
      key: keyOf(label, usedRowKeys),
      label,
      kind,
      values: columns.map((column) => num(valueAt(sheet, rowNumber, column.at))),
      remark: remarkColumn === null ? '' : text(valueAt(sheet, rowNumber, remarkColumn)),
    });
  }
  if (rows.length === 0) throw importFailed('The table has no rows under its header.');

  // Rule 5: the NRE block below the table.
  const nre = readNre(sheet, labelColumn, rowNumber);

  // Rule 6. Only the file's own name is kept, never a path a client put in front of it.
  const name = clip(
    fileName.split(/[\\/]/).pop()?.replaceAll('\u0000', '').trim() ?? '',
    255,
  );
  const document = {
    schemaVersion: 1,
    currency: 'INR',
    unitNote: 'INR per finished unit',
    columns: columns.map(({ key, label, discounted }) => ({ key, label, discounted })),
    rows,
    nreColumns: nre.columns,
    nreNote: nre.note,
    nre: nre.items,
    notes: [],
    source: {
      fileName: name || 'workbook.xlsx',
      sheetName: sheet.name,
      importedAt: now.toISOString(),
    },
  };

  // The import's answer is what the save will take, so a table that reads but breaks a bound the
  // save enforces (a 300-character label, a negative NRE amount) is refused here, naming it,
  // rather than at the save.
  const parsed = clientQuoteDocumentSchema.safeParse(document);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw importFailed(
      `The table on the "${sheet.name}" sheet cannot be a client quote: ${issue?.path.map(String).join('.') || 'table'}: ${issue?.message ?? 'invalid'}.`,
    );
  }
  return {
    data: parsed.data,
    warnings: [...warningsOf(columns, rows), ...nreWarningsOf(nre)],
  };
};

/**
 * Parse a workbook's quote table (contract rules 1-7). `fileName` is the upload's name,
 * kept in `source` with the sheet's; `now` stamps `source.importedAt`. Every failure, expected or
 * not, is a 422 BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED: whatever a workbook holds, it is the
 * workbook that could not be imported.
 */
export const parseClientQuoteWorkbook = async (
  buffer: Buffer,
  fileName: string,
  now: Date = new Date(),
): Promise<ClientQuoteImport> => {
  try {
    return readTable(await loadWorkbook(buffer), fileName, now);
  } catch (err) {
    if (isHttpError(err) && err.status === 422) throw err;
    throw importFailed('The workbook could not be read.', err);
  }
};
