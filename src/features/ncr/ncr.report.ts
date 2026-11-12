import type { ReportContent } from '../../shared/pdf/report-html.js';
import { formatReportDate } from '../../shared/pdf/report-html.js';
import type {
  NcrDisposition,
  NcrResponse,
  NcrSeverity,
  NcrStatus,
} from './ncr.schema.js';

/**
 * What the printed NCR says — the same content, in the same order, as the report preview the
 * frontend shows (NcrReportModal), so the download matches what was on screen. Pure: it turns an
 * NCR as the detail endpoint returns it into report content; its page is `ncr.report.html.ts`.
 */

const STATUS_LABELS: Record<NcrStatus, string> = {
  open: 'Open',
  disposition_approved: 'Disposition approved',
  closed: 'Closed',
};

const SEVERITY_LABELS: Record<NcrSeverity, string> = {
  major: 'Major',
  minor: 'Minor',
};

const DISPOSITION_LABELS: Record<NcrDisposition, string> = {
  return_to_vendor: 'Return to vendor',
  scrap: 'Scrap',
  use_as_is: 'Use as is',
  rework: 'Rework',
  sorting: 'Sorting',
};

/** Bumped when the report's content or layout changes, so open NCRs pick the change up. */
export const NCR_REPORT_TEMPLATE_VERSION = 2;

/** "NCR-2026-00012", with the revision when there is one. */
const numberOf = (ncr: NcrResponse): string =>
  ncr.revisionNumber > 0 ? `${ncr.ncrNumber} Rev ${ncr.revisionNumber}` : ncr.ncrNumber;

/** The download's filename. The number already carries its `NCR-` prefix. */
export const ncrReportFilename = (ncr: NcrResponse): string =>
  `${numberOf(ncr).replace(/\s+/g, '-')}.pdf`;

export const buildNcrReport = (ncr: NcrResponse, orgName: string): ReportContent => ({
  orgName,
  number: numberOf(ncr),
  barcodeValue: ncr.ncrNumber.replace(/[^A-Za-z0-9]/g, ''),
  issueDate: ncr.createdAt,
  details: [
    [
      { label: 'NCR number', value: numberOf(ncr), mono: true, strong: true },
      { label: 'Status', value: STATUS_LABELS[ncr.status], strong: true },
    ],
    [
      { label: 'Date raised', value: formatReportDate(ncr.createdAt) },
      { label: 'Severity', value: SEVERITY_LABELS[ncr.severity], strong: true },
    ],
    [
      {
        label: 'Target due date',
        value: ncr.dueDate ? formatReportDate(ncr.dueDate) : null,
      },
      { label: 'Issued by', value: ncr.issuedByName },
    ],
    [
      { label: 'Part number (MPN)', value: ncr.mpn, mono: true },
      { label: 'Material kind', value: ncr.materialKind },
    ],
    [{ label: 'Supplier / vendor', value: ncr.vendorName }],
    [
      { label: 'Affected quantity', value: String(ncr.affectedQty), strong: true },
      { label: 'Project', value: ncr.project?.name ?? null },
    ],
    ...(ncr.iqcTaskNumber || ncr.iqcTaskId
      ? [
          [
            {
              label: 'IQC inspection task',
              value: ncr.iqcTaskNumber ?? ncr.iqcTaskId,
              mono: true,
            },
          ],
        ]
      : []),
  ],
  sections: [
    {
      title: 'Non-conformance / deficiency description',
      kind: 'text',
      body: ncr.description,
    },
    {
      title: 'Material disposition & action',
      kind: 'fields',
      rows: [
        [
          {
            label: 'Disposition',
            value: ncr.disposition
              ? DISPOSITION_LABELS[ncr.disposition]
              : 'Pending disposition approval',
            strong: true,
          },
        ],
        [{ label: 'Disposition notes / instructions', value: ncr.dispositionNotes }],
        [
          {
            label: 'Disposition approved by',
            value: ncr.dispositionApprovedByName
              ? ncr.dispositionApprovedAt
                ? `${ncr.dispositionApprovedByName} (${formatReportDate(ncr.dispositionApprovedAt)})`
                : ncr.dispositionApprovedByName
              : null,
          },
        ],
        ...(ncr.vendorReturnNoteNumber
          ? [[{ label: 'Return note', value: ncr.vendorReturnNoteNumber, mono: true }]]
          : []),
      ],
    },
    {
      title: 'Verification & sign-off',
      kind: 'fields',
      rows: [
        [
          { label: 'Closure status', value: STATUS_LABELS[ncr.status], strong: true },
          {
            label: 'Closure date',
            value: ncr.closedAt ? formatReportDate(ncr.closedAt) : 'Pending resolution',
          },
        ],
        [{ label: 'Closed / verified by', value: ncr.closedByName }],
      ],
    },
  ],
});
