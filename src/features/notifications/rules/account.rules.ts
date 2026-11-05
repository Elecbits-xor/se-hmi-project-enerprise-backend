import { env } from '../../../config/env.js';
import { signupAlertEmail, signupWelcomeEmail } from '../emails/signup.emails.js';
import type { AccountEventType, EventOf, RuleEntry } from '../notifications.types.js';
import { contextRule } from './define.js';

/**
 * Who hears about a signup: the new user, by email only (they have never signed in, so the inbox
 * is off by default), and the event's fixed addresses, who get the new-signup alert. No
 * counterparty.
 */

export const accountRules: { [T in AccountEventType]: RuleEntry<EventOf<T>> } = {
  'account.signed_up': contextRule({
    notificationType: 'info',
    hasHyperlink: false,
    load: async ({ actor }, reader) => {
      const [member, orgName] = await Promise.all([
        reader.findMemberContact(actor.membershipId),
        reader.findOrgName(actor.orgId),
      ]);
      // A user or org deleted since the confirm leaves nobody to welcome.
      return member && orgName ? { member, orgName } : null;
    },
    counterparties: () => [],
    render: ({ actor, occurredAt }, { member, orgName }) => {
      const name = member.fullName ?? member.email;
      const link = actor.portalType === 'vendor' ? `${env.appUrl}/vendor` : env.appUrl;
      return {
        title: 'Welcome to Elecbits XOR',
        body: `Your account for ${orgName} is live.`,
        target: { kind: 'org', id: actor.orgId },
        email: signupWelcomeEmail({ firstName: name.split(' ')[0] ?? name, link }),
        fixedEmail: signupAlertEmail({
          side: actor.portalType === 'vendor' ? 'vendor' : 'client',
          name,
          orgName,
          email: member.email,
          signedUpAt: new Date(occurredAt),
          link: env.appUrl,
        }),
      };
    },
  }),
};
