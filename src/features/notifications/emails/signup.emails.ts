import type { EmailContent } from '../notifications.types.js';
import { brandedEmail, formatIst } from './layout.js';

/**
 * The signup emails (ported from platform-backend-v2's `registerWelcomeHtml` and
 * `registerWelcomeAdminHtml`): a welcome for the new user, and an alert for the event's fixed
 * addresses. Templates only — no event sends them yet.
 */

export const signupWelcomeEmail = (p: {
  firstName: string;
  link: string;
}): EmailContent =>
  brandedEmail({
    subject: 'Welcome to Elecbits XOR — your account is live',
    badge: 'ACCOUNT ACTIVATED',
    heading: 'Your account is live.',
    greeting: `Hi ${p.firstName},`,
    paragraphs: [
      'XOR brings component sourcing, PCB fabrication, assembly and box build into one workflow. You no longer need to manage multiple vendors, chase quotes, or track orders across disconnected systems.',
      'Create your first project and get a quote in minutes.',
    ],
    action: { label: 'Start Your First Project', url: p.link },
  });

export const signupAlertEmail = (p: {
  side: 'client' | 'vendor';
  name: string;
  orgName: string;
  email: string;
  signedUpAt: Date;
  link: string;
}): EmailContent =>
  brandedEmail({
    subject: `New signup on XOR — ${p.name}`,
    badge: 'NEW SIGNUP',
    heading: `A new ${p.side} just signed up.`,
    paragraphs: [
      'Their account is now active on XOR. Review their profile and follow up within 1 business day to ensure a smooth onboarding.',
    ],
    details: [
      { label: 'Name', value: p.name },
      { label: 'Organization', value: p.orgName },
      { label: 'Email', value: p.email },
      { label: 'Signed up', value: formatIst(p.signedUpAt) },
    ],
    action: { label: 'Open XOR', url: p.link },
    footnote: 'This is an automated alert from XOR. Do not reply to this email.',
  });
