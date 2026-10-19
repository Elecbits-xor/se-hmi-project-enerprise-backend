import { env } from '../../config/env.js';
import { escapeHtml } from '../../shared/email.js';

/**
 * The one layout every notification email uses. Pure — no I/O — so a rule only decides what an
 * email says; this decides how it looks, and escapes every line once, here.
 *
 * Like the RFQ mails, a notification email links only to the app's front door, never to anything
 * that grants access, so a forwarded copy is harmless.
 */

/** An email's content without its recipient — one per event, sent to each recipient. */
export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export const emailLayout = (ctx: {
  subject: string;
  /** Plain-text paragraphs. Names in them are user-typed, so they are escaped for the HTML. */
  lines: string[];
  /** What the reader should do next, after "Sign in at <app> and …". */
  action: string;
}): EmailContent => ({
  subject: ctx.subject,
  text: [...ctx.lines, `Sign in at ${env.appUrl} and ${ctx.action}.`].join('\n\n'),
  html:
    ctx.lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('') +
    `<p>Sign in at <a href="${env.appUrl}">${env.appUrl}</a> and ${escapeHtml(ctx.action)}.</p>`,
});
