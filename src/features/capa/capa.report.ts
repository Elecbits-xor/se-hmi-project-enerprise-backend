import type { ReportContent } from '../../shared/pdf/report-html.js';
import { formatReportDate } from '../../shared/pdf/report-html.js';
import type { CapaResponse, CapaStatus } from './capa.schema.js';

/**
 * What the printed CAPA says — the same content, in the same order, as the report preview the
 * frontend shows (CapaReportModal), so the download matches what was on screen. Pure: it turns a
 * CAPA as the detail endpoint returns it into report content; its page is `capa.report.html.ts`.
 */

const STATUS_LABELS: Record<CapaStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  closed: 'Closed',
};

/** Bumped when the report's content or layout changes, so open CAPAs pick the change up. */
export const CAPA_REPORT_TEMPLATE_VERSION = 2;

/** The download's filename. The number already carries its `CAPA-` prefix. */
export const capaReportFilename = (capa: CapaResponse): string =>
  `${capa.capaNumber}.pdf`;

export const buildCapaReport = (capa: CapaResponse, orgName: string): ReportContent => {
  const isClosed =
    capa.status === 'closed' || Boolean(capa.closedByName || capa.closedAt);
  return {
    orgName,
    number: capa.capaNumber,
    barcodeValue: capa.capaNumber.replace(/[^A-Za-z0-9]/g, ''),
    issueDate: capa.createdAt,
    details: [
      [
        { label: 'CAPA number', value: capa.capaNumber, mono: true, strong: true },
        { label: 'Status', value: STATUS_LABELS[capa.status], strong: true },
      ],
      [
        { label: 'Date initiated', value: formatReportDate(capa.createdAt) },
        {
          label: 'Target date',
          value: capa.targetDate ? formatReportDate(capa.targetDate) : null,
        },
      ],
      [
        { label: 'Assigned owner', value: capa.ownerName },
        {
          label: 'Source NCR',
          value: capa.ncrNumber ?? (capa.ncrId ? 'Linked NCR' : 'Direct / internal'),
          mono: Boolean(capa.ncrNumber),
        },
      ],
      [{ label: 'CAPA title', value: capa.title, strong: true }],
    ],
    sections: [
      {
        title: 'Problem statement / triggering non-conformance',
        kind: 'text',
        body: capa.description,
      },
      {
        title: 'Immediate containment / correction action',
        kind: 'text',
        body: capa.immediateCorrection,
      },
      { title: 'Root cause analysis (RCA)', kind: 'text', body: capa.rootCause },
      {
        title: 'Corrective & preventive action plan',
        kind: 'text',
        body: capa.actionPlan,
      },
      {
        title: 'Verification of effectiveness plan',
        kind: 'text',
        body: capa.verificationPlan,
      },
      // Only once there is something to say about closing it, as on screen.
      ...(isClosed
        ? [
            {
              title: 'Closure',
              kind: 'fields' as const,
              rows: [
                [
                  { label: 'Closed by', value: capa.closedByName },
                  {
                    label: 'Closure date',
                    value: capa.closedAt ? formatReportDate(capa.closedAt) : null,
                  },
                ],
              ],
            },
          ]
        : []),
    ],
  };
};
