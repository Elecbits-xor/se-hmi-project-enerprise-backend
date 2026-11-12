import { escapeHtml } from '../../../shared/email.js';
import type { EmailContent } from '../notifications.types.js';

/**
 * The branded layout for the notification emails that carry a full template (project created,
 * signup) — ported from platform-backend-v2's design: a header, a badge and heading, paragraphs,
 * an optional details table, one button and the company footer. Pure, no I/O.
 *
 * Every value is escaped here, once: names and emails in these mails are user-typed, and
 * unescaped they could inject markup or links into a mail sent under our address. Inline styles
 * and tables only, because that is all email clients reliably render; the wordmark is text, not
 * an image, because several clients block remote images (and none render SVG).
 */

export interface BrandedEmailInput {
  subject: string;
  /** The small upper-case label above the heading. */
  badge: string;
  heading: string;
  greeting?: string;
  paragraphs: string[];
  details?: { label: string; value: string }[];
  action: { label: string; url: string };
  /** A closing line under the button, e.g. "this is an automated alert". */
  footnote?: string;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Noto Sans','Segoe UI',sans-serif";
const NAVY = '#00002C';
const BLUE = '#1A5CFF';
const PAGE = '#F0F6FF';

const paragraph = (text: string) =>
  `<p style="margin:0 0 16px 0;font-family:${FONT};font-size:15px;line-height:1.6;color:#33334D;">${escapeHtml(text)}</p>`;

const detailsTable = (details: NonNullable<BrandedEmailInput['details']>) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:${PAGE};border:1px solid #C0D9FF;border-radius:12px;margin:8px 0 16px 0;">` +
  details
    .map(
      (d) =>
        `<tr><td style="padding:10px 16px;font-family:${FONT};font-size:13px;color:#808080;width:38%;">${escapeHtml(d.label)}</td>` +
        `<td style="padding:10px 16px;font-family:${FONT};font-size:14px;font-weight:600;color:${NAVY};">${escapeHtml(d.value)}</td></tr>`,
    )
    .join('') +
  '</table>';

export const brandedEmail = (input: BrandedEmailInput): EmailContent => {
  const url = escapeHtml(input.action.url);
  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(input.subject)}</title></head>
<body style="margin:0;padding:0;background-color:${PAGE};">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:${PAGE};"><tr><td align="center" style="padding:32px 16px 48px 16px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="max-width:600px;width:100%;background-color:#FFFFFF;border-radius:16px;">
<tr><td style="background-color:${NAVY};border-radius:16px 16px 0 0;padding:24px 32px;font-family:${FONT};font-size:20px;font-weight:700;color:#FFFFFF;">Elecbits XOR</td></tr>
<tr><td style="padding:32px;">
<p style="margin:0 0 8px 0;font-family:${FONT};font-size:11px;font-weight:600;letter-spacing:0.08em;color:${BLUE};">${escapeHtml(input.badge)}</p>
<h1 style="margin:0 0 24px 0;font-family:${FONT};font-size:24px;line-height:1.3;color:${NAVY};">${escapeHtml(input.heading)}</h1>
${input.greeting ? paragraph(input.greeting) : ''}${input.paragraphs.map(paragraph).join('')}${input.details?.length ? detailsTable(input.details) : ''}
<p style="margin:24px 0;"><a href="${url}" style="display:inline-block;padding:14px 28px;background-color:${BLUE};border-radius:8px;font-family:${FONT};font-size:14px;font-weight:600;color:#FFFFFF;text-decoration:none;">${escapeHtml(input.action.label)}</a></p>
${input.footnote ? `<p style="margin:0;font-family:${FONT};font-size:12px;color:#808080;">${escapeHtml(input.footnote)}</p>` : ''}
</td></tr>
<tr><td style="padding:20px 32px;border-top:1px solid #E6EEFA;font-family:${FONT};font-size:11px;line-height:1.6;color:#808080;">
&#169; Elecbits &nbsp;|&nbsp; Azoox Technologies Private Limited<br>platform@elecbits.in &nbsp;&#183;&nbsp; +91-9560846144<br>HIG No 2000, Yelahanka Satellite Town, Yelahanka New Town, Bengaluru, Karnataka 560064
</td></tr>
</table></td></tr></table>
</body></html>`;

  const text = [
    input.heading,
    ...(input.greeting ? [input.greeting] : []),
    ...input.paragraphs,
    ...(input.details?.length
      ? [input.details.map((d) => `${d.label}: ${d.value}`).join('\n')]
      : []),
    `${input.action.label}: ${input.action.url}`,
    ...(input.footnote ? [input.footnote] : []),
    '— Team Elecbits',
  ].join('\n\n');

  return { subject: input.subject, html, text };
};

/** A timestamp as the team reads it — Indian time, e.g. "05 Nov 2026, 02:30 pm". */
export const formatIst = (at: Date): string =>
  at.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
