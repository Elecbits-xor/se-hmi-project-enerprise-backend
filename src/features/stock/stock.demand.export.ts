import ExcelJS from 'exceljs';
import type { DemandLine, DemandStatus } from './stock.demand.schema.js';

/**
 * The "to buy" workbook for one project: every line the vendor's shelf does not cover.
 *
 * TWO SHEETS, ON PURPOSE.
 *
 *   1. "BOM" is a plain BOM and nothing else: the header on row 1, one row per part, no title and
 *      no total. It is shaped like the sample BOM the upload expects, because the point of the
 *      file is to be sent on, and the BOM importer (ours, and a distributor's) reads the FIRST
 *      sheet and takes every row under the header as a part. A title above it is survivable; a
 *      total row below it was not: it came back in as a part with a quantity and no MPN.
 *   2. "Stock detail" carries the context a buyer decides with (requirement, usable stock, stock
 *      in IQC, status, the vendor's own item) and the total. No importer reads past sheet one.
 *
 * QTY is the quantity TO BUY for the whole project, not per board, so a re-import of this file
 * is built for 1 board.
 *
 * Every cell is written as a typed VALUE, never a formula, so customer BOM text that happens to
 * start with `=` or `+` lands as text and cannot run as a formula when the file is opened.
 */

const STATUS_LABELS: Record<DemandStatus, string> = {
  covered: 'Ready',
  covered_after_iqc: 'Ready after IQC',
  partial: 'Short',
  out_of_stock: 'Out of stock',
  not_stocked: 'Not stocked',
};

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF1F3F5' },
};
const THIN_BORDER: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFD7DBE0' },
};
const QTY_FORMAT = '#,##0';

type Column = {
  header: string;
  width: number;
  value: (line: DemandLine, index: number) => string | number | null;
  isQuantity?: boolean;
  isEmphasis?: boolean;
};

/*
 * The importable sheet, in the sample BOM's own column order and names: "QTY" and
 * "Manufacturer Part No." are what the upload recognises as the quantity and the MPN.
 */
const BOM_COLUMNS: Column[] = [
  { header: 'Description', width: 40, value: (line) => line.description },
  { header: 'QTY', width: 10, value: (line) => line.shortageQty, isQuantity: true },
  { header: 'Make', width: 24, value: (line) => line.manufacturer },
  { header: 'Manufacturer Part No.', width: 28, value: (line) => line.mpn },
  { header: 'Designators', width: 24, value: (line) => line.designators },
];

const DETAIL_COLUMNS: Column[] = [
  { header: '#', width: 5, value: (_, index) => index + 1 },
  { header: 'MPN', width: 26, value: (line) => line.mpn },
  { header: 'Manufacturer', width: 22, value: (line) => line.manufacturer },
  {
    header: 'Qty to buy',
    width: 12,
    value: (line) => line.shortageQty,
    isQuantity: true,
    isEmphasis: true,
  },
  { header: 'Required', width: 11, value: (line) => line.requiredQty, isQuantity: true },
  {
    header: 'Usable stock',
    width: 13,
    value: (line) => line.availableQty,
    isQuantity: true,
  },
  { header: 'In IQC', width: 9, value: (line) => line.pendingIqcQty, isQuantity: true },
  { header: 'Status', width: 16, value: (line) => STATUS_LABELS[line.status] },
  {
    header: 'Your item',
    width: 17,
    value: (line) => line.material?.materialCode ?? null,
  },
];

/** Header on `headerRowNumber`, then one row per line. Returns the last data row's number. */
const writeTable = (
  sheet: ExcelJS.Worksheet,
  columns: Column[],
  lines: DemandLine[],
  headerRowNumber: number,
): number => {
  sheet.columns = columns.map((column) => ({ width: column.width }));
  const headerRow = sheet.getRow(headerRowNumber);
  columns.forEach((column, index) => {
    const cell = headerRow.getCell(index + 1);
    cell.value = column.header;
    cell.font = { bold: true };
    cell.fill = HEADER_FILL;
    cell.border = { bottom: THIN_BORDER };
    cell.alignment = {
      vertical: 'middle',
      horizontal: column.isQuantity ? 'right' : 'left',
    };
  });
  headerRow.height = 20;

  lines.forEach((line, lineIndex) => {
    const row = sheet.getRow(headerRowNumber + 1 + lineIndex);
    columns.forEach((column, index) => {
      const cell = row.getCell(index + 1);
      cell.value = column.value(line, lineIndex);
      cell.border = { bottom: THIN_BORDER };
      cell.alignment = { vertical: 'top', wrapText: column.header === 'Description' };
      if (column.isQuantity) cell.numFmt = QTY_FORMAT;
      if (column.isEmphasis) cell.font = { bold: true, color: { argb: 'FFB91C1C' } };
    });
  });

  const lastRow = headerRowNumber + lines.length;
  if (lines.length > 0) {
    // Filter buttons on the header, over the data rows only.
    sheet.autoFilter = {
      from: { row: headerRowNumber, column: 1 },
      to: { row: lastRow, column: columns.length },
    };
  }
  return lastRow;
};

export const buildToBuyWorkbook = async (input: {
  projectName: string;
  buildQuantity: number;
  /** Only the lines with something to buy, in the order they should appear. */
  lines: DemandLine[];
  generatedAt: Date;
}): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'XOR Enterprise';
  workbook.created = input.generatedAt;

  // 1. The importable BOM. First sheet, header on row 1, nothing but parts under it.
  const bom = workbook.addWorksheet('BOM', { views: [{ state: 'frozen', ySplit: 1 }] });
  writeTable(bom, BOM_COLUMNS, input.lines, 1);

  // 2. The context and the total, for the person deciding what to order.
  const detail = workbook.addWorksheet('Stock detail', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  detail.getCell('A1').value = `To buy: ${input.projectName}`;
  detail.getCell('A1').font = { bold: true, size: 14 };
  detail.getCell('A2').value =
    `For ${input.buildQuantity.toLocaleString('en-IN')} board${input.buildQuantity === 1 ? '' : 's'}` +
    ` · ${input.lines.length} line${input.lines.length === 1 ? '' : 's'} to buy` +
    ` · Generated ${input.generatedAt.toISOString().slice(0, 10)}` +
    ' · Only cleared, in-date, unreserved stock is counted as usable.' +
    ' · QTY on the BOM sheet is the project total: build it for 1 board when importing.';
  detail.getCell('A2').font = { color: { argb: 'FF6B7280' }, size: 10 };

  const lastRow = writeTable(detail, DETAIL_COLUMNS, input.lines, 4);
  if (input.lines.length === 0) {
    detail.getCell('A5').value =
      'Nothing to buy: your shelf covers every line of this project.';
  } else {
    const qtyColumn =
      DETAIL_COLUMNS.findIndex((column) => column.header === 'Qty to buy') + 1;
    const totalRow = detail.getRow(lastRow + 1);
    totalRow.getCell(qtyColumn - 1).value = 'Total';
    totalRow.getCell(qtyColumn).value = input.lines.reduce(
      (sum, line) => sum + line.shortageQty,
      0,
    );
    totalRow.getCell(qtyColumn).numFmt = QTY_FORMAT;
    totalRow.font = { bold: true };
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
};
