import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import createError from 'http-errors';
import {
  CLIENT_QUOTE_MAX_COLUMNS,
  CLIENT_QUOTE_MAX_NRE,
  CLIENT_QUOTE_MAX_ROWS,
  clientQuoteDocumentSchema,
  type ClientQuoteDocument,
  type ClientQuoteImport,
} from './boxbuild.clientQuote.schema.js';

/**
 * Reads the "For Customer" table of a costing workbook into a ClientQuoteDocument — the parse
 * behind POST …/client-quote/import, which stores nothing. A buffer in; the document and its
 * warnings out, or a 422 BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED with a short reason.
 *
 * The rules are the contract's (CONTRACT-CLIENT-QUOTE.md, "Excel import"), and mirror the reference
 * parser the golden document was produced with — openpyxl with `data_only`. So a cell is read as
 * the workbook last calculated it: a formula's cached result, never the formula, which means
 * nothing in the file is evaluated and no external link in it is ever followed. And a merged cell
 * reads as empty everywhere but its top-left corner, as openpyxl reads it, where ExcelJS would
 * repeat the corner's value across the whole merge.
 *
 * The workbook is untrusted input. The route caps the upload at CLIENT_QUOTE_WORKBOOK_MAX_BYTES;
 * the archive is then checked here before ExcelJS opens it (`checkArchive`), because an xlsx is a
 * zip, and a few megabytes of zip can inflate to gigabytes.
 */

/** The largest workbook the import route accepts. The Schneider workbook is 1.4 MB. */
export const CLIENT_QUOTE_WORKBOOK_MAX_BYTES = 5 * 1024 * 1024;

// What the unpacked archive may hold. ExcelJS parses every sheet whole, so this is what bounds an
// import's cost: the Schneider workbook unpacks to 15 MB in 50 parts and takes ~2.5 s and ~200 MB
// to parse; one unpacking to just under this cap, ~5 s and ~450 MB.
const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;
const MAX_ARCHIVE_PARTS = 1_000;

// The sheet the table lives on, and the cells that mark its parts (contract rules 1, 3 and 5).
const FOR_CUSTOMER_SHEET = /^\s*for\s*customer\s*$/i;
const HEADER_LABEL = 'cost element';
const REMARK_HEADERS = new Set(['remark', 'remarks']);
const NRE_HEADING = /^(one[\s-]*time\s+)?nre$/i;

// Excel's own grid: a column past XFD cannot exist, so a walk to the right stops there.
const MAX_SHEET_COLUMN = 16_384;

// A subtotal that differs from its rows by more than this is worth a second look (rule 7).
const SUM_TOLERANCE = 0.01;

const importFailed = (reason: string, cause?: unknown) =>
  createError(422, reason, {
    code: 'BOXBUILD_CLIENT_QUOTE_IMPORT_FAILED',
    // Logged with the 422 (pino appends a cause to the message); never sent to the client.
    ...(cause === undefined ? {} : { cause }),
  });

// ── The archive ─────────────────────────────────────────────────────

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_CENTRAL_HEADER = 0x02014b50;
const ZIP_END_RECORD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/**
 * Refuses an archive before ExcelJS inflates it: not a zip, damaged, encrypted, spanned, or
 * unpacking past MAX_UNPACKED_BYTES. ExcelJS (through JSZip) inflates every part whole and checks
 * its size only afterwards, so a part declaring 1 KB and inflating to gigabytes would exhaust the
 * process first. Every part is inflated here with its declared size as the ceiling instead, and
 * the declared sizes are capped in total: the most this costs is the cap.
 *
 * The end record is found as JSZip finds it (the last one in the file), and must sit exactly at
 * the end, after a central directory that ends exactly where it starts. That leaves no prepended
 * or interleaved bytes for the two readers to resolve differently: the parts checked here are the
 * parts ExcelJS reads.
 */
const checkArchive = (buffer: Buffer): void => {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== ZIP_LOCAL_HEADER) {
    throw importFailed(
      'The file is not an .xlsx workbook. A password-protected workbook or an older .xls ' +
        'cannot be read: save it as an unprotected .xlsx and import it again.',
    );
  }
  const damaged = (cause?: unknown) =>
    importFailed('The workbook could not be read: the file is damaged.', cause);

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

  let unpacked = 0;
  let at = directoryStart;
  for (let part = 0; part < parts; part += 1) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== ZIP_CENTRAL_HEADER) throw damaged();
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const packedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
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
    let inflated: number;
    try {
      inflated =
        method === 0
          ? data.length
          : inflateRawSync(data, { maxOutputLength: Math.max(size, 1) }).length;
    } catch (err) {
      throw damaged(err);
    }
    if (inflated !== size) throw damaged();

    at +=
      46 +
      buffer.readUInt16LE(at + 28) +
      buffer.readUInt16LE(at + 30) +
      buffer.readUInt16LE(at + 32);
  }
  // JSZip reads directory entries for as long as their signature runs, not as many as the end
  // record counts: an entry past the count would be read there and never checked here.
  if (at !== end) throw damaged();
};

const loadWorkbook = async (buffer: Buffer): Promise<ExcelJS.Workbook> => {
  checkArchive(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(
      buffer as unknown as Parameters<typeof workbook.xlsx.load>[0],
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

/** Python's `str()` of a value, for the few non-text values a label or remark cell can hold. */
const display = (value: Exclude<Scalar, null>): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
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

// ── The table ───────────────────────────────────────────────────────

/** The first cell reading "Cost element", row by row, left to right (rule 2). Every existing cell
 *  is visited at most once; ExcelJS offers no early exit, so a found header just skips the rest. */
const findHeader = (sheet: ExcelJS.Worksheet): { row: number; column: number } | null => {
  let header: { row: number; column: number } | null = null;
  sheet.eachRow((row, rowNumber) => {
    if (header) return;
    row.eachCell((cell, column) => {
      if (!header && text(scalarOfCell(cell)).toLowerCase() === HEADER_LABEL) {
        header = { row: rowNumber, column };
      }
    });
  });
  return header;
};

/** The sheet holding the table, and its header cell (rules 1 and 2). */
const findTable = (workbook: ExcelJS.Workbook) => {
  const named = workbook.worksheets.find((sheet) => FOR_CUSTOMER_SHEET.test(sheet.name));
  if (named) {
    const header = findHeader(named);
    if (!header) {
      throw importFailed(`The "${named.name}" sheet has no "Cost element" header.`);
    }
    return { sheet: named, header };
  }
  for (const sheet of workbook.worksheets) {
    const header = findHeader(sheet);
    if (header) return { sheet, header };
  }
  throw importFailed('No For Customer table found.');
};

type Column = ClientQuoteDocument['columns'][number] & { at: number };
type Row = ClientQuoteDocument['rows'][number];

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

/**
 * Parse a workbook's For Customer table (contract rules 1-7). `fileName` is the upload's name,
 * kept in `source` with the sheet's; `now` stamps `source.importedAt`.
 */
export const parseClientQuoteWorkbook = async (
  buffer: Buffer,
  fileName: string,
  now: Date = new Date(),
): Promise<ClientQuoteImport> => {
  const workbook = await loadWorkbook(buffer);
  const { sheet, header } = findTable(workbook);
  const labelColumn = header.column;

  // Rule 3: the headers right of "Cost element", up to a blank or the remarks column.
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
    throw importFailed('The table has no columns to the right of "Cost element".');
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
    const kind: Row['kind'] = lower.startsWith('total')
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

  // Rule 5: the first NRE heading below the table, then its items while the label holds
  // something. An item priced in text ("TBD") has no amount and keeps the text as its note.
  const nre: ClientQuoteDocument['nre'] = [];
  for (let at = rowNumber; at <= sheet.rowCount; at += 1) {
    if (!NRE_HEADING.test(text(valueAt(sheet, at, labelColumn)))) continue;
    for (let item = at + 1; ; item += 1) {
      const label = text(valueAt(sheet, item, labelColumn));
      if (!label) break;
      if (nre.length === CLIENT_QUOTE_MAX_NRE) {
        throw importFailed(
          `The NRE block has more than ${CLIENT_QUOTE_MAX_NRE} items; a client quote holds at most ${CLIENT_QUOTE_MAX_NRE}.`,
        );
      }
      const cell = valueAt(sheet, item, labelColumn + 1);
      const amount = num(cell);
      nre.push({ label, amount, note: amount === null ? text(cell) : '' });
    }
    break;
  }

  // Rule 6. Only the file's own name is kept, never a path a client put in front of it.
  const name = fileName.split(/[\\/]/).pop()?.replaceAll('\u0000', '').trim() ?? '';
  const document = {
    schemaVersion: 1,
    currency: 'INR',
    unitNote: 'INR per finished unit',
    columns: columns.map(({ key, label, discounted }) => ({ key, label, discounted })),
    rows,
    nre,
    notes: [],
    source: {
      fileName: name.slice(0, 255) || 'workbook.xlsx',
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
      `The For Customer table cannot be a client quote: ${issue?.path.map(String).join('.') || 'table'}: ${issue?.message ?? 'invalid'}.`,
    );
  }
  return { data: parsed.data, warnings: warningsOf(columns, rows) };
};
