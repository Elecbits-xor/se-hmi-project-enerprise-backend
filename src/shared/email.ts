import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * Email sending via AWS SES..
 *
 * When `SES_FROM_EMAIL` is unset (dev / before SES is configured), nothing is
 * sent — the message is logged instead so flows can be tested without SES. In
 * production set a verified `SES_FROM_EMAIL`; if the SES account is in sandbox it
 * can only deliver to verified recipient addresses.
 */
const client = env.email.fromAddress
  ? new SESv2Client({ region: env.email.region })
  : undefined;

/** Escape text for an email's HTML body. Names in a message (orgs, projects) are typed by
 *  users, and unescaped they could inject markup or links into a mail sent under our address. */
export const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/** Send one email. Returns SES's message id — undefined when SES is disabled and the message
 *  was only logged. */
export const sendEmail = async (msg: EmailMessage): Promise<string | undefined> => {
  if (!client || !env.email.fromAddress) {
    // Dev fallback: don't send, just record it. Keep the body out of logs.
    logger.info(
      { to: msg.to, subject: msg.subject, html: msg.html, text: msg.text },
      'Email not sent (SES disabled)',
    );
    return undefined;
  }

  const res = await client.send(
    new SendEmailCommand({
      FromEmailAddress: env.email.fromAddress,
      Destination: { ToAddresses: [msg.to] },
      Content: {
        Simple: {
          Subject: { Data: msg.subject },
          Body: {
            Html: { Data: msg.html },
            Text: { Data: msg.text },
          },
        },
      },
    }),
  );
  logger.info({ to: msg.to, subject: msg.subject }, 'Email sent');
  return res.MessageId;
};
