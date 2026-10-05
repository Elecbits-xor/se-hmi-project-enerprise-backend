import { env } from '../../config/env.js';
import { escapeHtml, type EmailMessage } from '../../shared/email.js';

/**
 * The notifications an RFQ share sends. Pure message builders — no I/O — so the service decides
 * who receives them and these only decide what they say.
 *
 * Like the partner-invite mail, they are notifications, not actions: there is no link that
 * grants anything, only the app's front door, so a forwarded copy is harmless.
 */

/** To the vendor org's owner: a customer has asked them to quote. */
export const rfqReceivedEmail = (
  to: string,
  ctx: { customerName: string; projectName: string },
): EmailMessage => ({
  to,
  subject: `New RFQ from ${ctx.customerName}: ${ctx.projectName}`,
  text:
    `${ctx.customerName} has sent you a request for quote for "${ctx.projectName}" on XOR.\n\n` +
    `Sign in at ${env.appUrl} and open RFQs to view the project and send your quote.`,
  html:
    `<p><strong>${escapeHtml(ctx.customerName)}</strong> has sent you a request for quote for ` +
    `<strong>${escapeHtml(ctx.projectName)}</strong> on XOR.</p>` +
    `<p>Sign in at <a href="${env.appUrl}">${env.appUrl}</a> and open RFQs to view the project ` +
    `and send your quote.</p>`,
});

/** To the sender and their org's owner: a record of what was sent, and to whom. */
export const rfqSentEmail = (
  to: string,
  ctx: { senderName: string; projectName: string; vendorNames: string[] },
): EmailMessage => ({
  to,
  subject: `RFQ sent: ${ctx.projectName}`,
  text:
    `${ctx.senderName} sent the request for quote for "${ctx.projectName}" to ` +
    `${ctx.vendorNames.join(', ')} on XOR.\n\n` +
    `Sign in at ${env.appUrl} to follow the quotes as they arrive.`,
  html:
    `<p><strong>${escapeHtml(ctx.senderName)}</strong> sent the request for quote for ` +
    `<strong>${escapeHtml(ctx.projectName)}</strong> to:</p>` +
    `<ul>${ctx.vendorNames.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` +
    `<p>Sign in at <a href="${env.appUrl}">${env.appUrl}</a> to follow the quotes as they ` +
    `arrive.</p>`,
});
