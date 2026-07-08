import ExcelJS from 'exceljs';
import createError from 'http-errors';
import { extname } from 'node:path';
import { converse } from '../../shared/bedrock.js';
import {
  BOM_DETECT_MAX_TOKENS,
  BOM_DETECT_SAMPLE_RECORDS,
} from '../../shared/constants/constants.js';
import type { UploadedFile } from '../uploads/upload.types.js';
import { HEADER_DETECTION_PROMPT } from './bom.prompt.js';

/** Escape a value for a CSV cell (quote it if it contains comma/quote/newline). */
const csvCell = (value: string): string =>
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
      cells.push(csvCell(row.getCell(col).text));
    }
    lines.push(cells.join(','));
  });
  return lines.join('\n');
};

/** Dispatch by extension to produce CSV text. */
const toCsv = async (file: UploadedFile): Promise<string> => {
  const ext = extname(file.originalName).toLowerCase();
  if (ext === '.csv') return file.buffer.toString('utf8');
  if (ext === '.xlsx') return xlsxToCsv(file.buffer);
  throw createError(400, 'Unsupported BOM file type (use .csv or .xlsx)');
};

export const extractBom = async (file: UploadedFile): Promise<unknown> => {
  const getData = async (file: any): Promise<any> => {
    const csv = await toCsv(file);

    if (!csv.trim()) throw createError(422, `File "${file.originalName}" is empty`);

    const csvArray = csv
      .trim()
      .split(/\r?\n/)
      .slice(0, BOM_DETECT_SAMPLE_RECORDS)
      .map((row) => row.split(','));

    type Result =
      { success: true; headerRow: number } | { success: false; error: string };

    function findBomHeaderRow(csvArray: string[][]): Result {
      const HEADER_ALIASES: Record<'mpn' | 'quantity', string[]> = {
        mpn: [
          'mpn',
          'manufacturer part number',
          'manufacturing part number',
          'manufacturer part no',
          'manufacturer part #',
          'manufacturer pn',
          'manufacturer p/n',
          'manufacturer number',
          'mfr part number',
          'mfr part no',
          'mfr part #',
          'mfr pn',
          'mfr p/n',
          'mfr #',
          'mfg part number',
          'mfg part no',
          'mfg pn',
          'mfg p/n',
          'manuf part number',
          'vendor part number',
          'vendor part no',
          'vendor pn',
          'supplier part number',
          'supplier part no',
          'supplier pn',
          'oem part number',
          'oem pn',
          'part number',
          'part no',
          'part num',
          'part #',
          'part id',
          'partnumber',
          'part_number',
          'part-number',
          'component part number',
          'mpn number',
          'mpn #',
          'pn',
          'p/n',
          'pn#',
        ],
        quantity: [
          'qty',
          'quantity',
          'required quantity',
          'req qty',
          'required qty',
          'bom qty',
          'qty per',
          'qty/board',
          'qty per board',
          'qty per assembly',
          'qty per unit',
          'quantity per',
          'count',
          'no of parts',
          'units',
          'qnty',
          'quantitiy',
          'total qty',
          'line qty',
          'qty required',
          'qty needed',
        ],
      };

      // normalize a cell for comparison
      const norm = (s: unknown): string =>
        String(s ?? '')
          .replace(/\u00a0/g, ' ')
          .toLowerCase()
          .replace(/["']/g, '')
          .replace(/[._#:]+$/g, '')
          .replace(/[_\-\/]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      // reverse lookup: normalized alias -> "mpn" | "quantity"
      const lookup = new Map<string, 'mpn' | 'quantity'>();
      for (const key of ['mpn', 'quantity'] as const)
        for (const alias of HEADER_ALIASES[key]) lookup.set(norm(alias), key);

      // find the best candidate row: the one matching the most distinct anchors
      let best: {
        rowIdx: number;
        hasMpn: boolean;
        hasQty: boolean;
        score: number;
      } | null = null;

      for (let rowIdx = 0; rowIdx < csvArray.length; rowIdx++) {
        const seen = new Set<string>();
        for (const cell of csvArray[rowIdx] ?? []) {
          const key = lookup.get(norm(cell));
          if (key) seen.add(key);
        }
        if (seen.size === 0) continue;
        if (!best || seen.size > best.score)
          best = {
            rowIdx,
            hasMpn: seen.has('mpn'),
            hasQty: seen.has('quantity'),
            score: seen.size,
          };
      }

      // no row matched any alias at all -> not a BOM
      if (!best)
        return { success: false, error: 'Not a BOM document: no header row found.' };

      // header found but missing anchors
      if (!best.hasMpn && !best.hasQty)
        return { success: false, error: 'No MPN or Qty column found.' };
      if (!best.hasMpn) return { success: false, error: 'No MPN column found.' };
      if (!best.hasQty) return { success: false, error: 'No Qty column found.' };

      return { success: true, headerRow: best.rowIdx };
    }

    const result = findBomHeaderRow(csvArray);

    if (!result?.success) {
      throw createError(422, result.error);
    }

    const headerRow = result?.headerRow ?? -1;

    const headerRowData = csvArray[headerRow] ?? [];

    const headerIndexMap: Record<string, number> = {};
    headerRowData.forEach((cell, idx) => {
      const name = String(cell ?? '')
        .replace(/\u00a0/g, ' ')
        .trim();
      headerIndexMap[name] = idx;
    });

    const raw = await converse(
      {
        system: HEADER_DETECTION_PROMPT,
        content: [{ text: JSON.stringify(headerIndexMap) }],
      },
      { maxTokens: BOM_DETECT_MAX_TOKENS },
    );

    const finalHeaderMap = JSON.parse(String(raw)) as Record<string, number>;

    const extractBomJson = (
      csvArray: string[][],
      finalHeaderMap: Record<string, number>,
      headerRow: number,
    ): Record<string, string | null>[] => {
      const maxColumnIndex = Math.max(...Object.values(finalHeaderMap));

      return (
        csvArray
          .slice(headerRow + 1)
          .filter((row) => row.length > maxColumnIndex)
          .map((row) => {
            const obj: Record<string, string | null> = {};

            Object.entries(finalHeaderMap).forEach(([header, columnIndex]) => {
              const value = row[columnIndex];

              obj[header] =
                value !== undefined && value.trim() !== '' ? value.trim() : null;
            });

            return obj;
          })
          // Skip rows where all mapped columns are null
          .filter((row) => Object.values(row).some((value) => value !== null))
      );
    };

    return extractBomJson(csvArray, finalHeaderMap, headerRow);
  };

  return await getData(file);
};
