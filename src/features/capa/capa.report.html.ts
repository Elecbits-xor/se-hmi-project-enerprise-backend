import {
  fieldTable,
  renderSection,
  reportDocument,
  reportFooter,
  reportMasthead,
  type ReportContent,
} from '../../shared/pdf/report-html.js';

/**
 * The CAPA's printed page, built from the shared report blocks (`shared/pdf/report-html.ts`):
 * masthead, the record's key facts, its numbered sections, footer. What it SAYS is
 * `capa.report.ts`; this file only decides how the page is put together, so the CAPA's layout
 * can change without touching the NCR's.
 */

const TITLE = 'Corrective & Preventive Action (CAPA) Report';

export const renderCapaReportHtml = (report: ReportContent, generatedAt: Date): string =>
  reportDocument({
    documentTitle: `${TITLE} ${report.number}`,
    body: `
  ${reportMasthead(report, TITLE)}
  ${fieldTable(report.details)}
  ${report.sections.map(renderSection).join('\n  ')}
  ${reportFooter(report, generatedAt)}`,
  });
