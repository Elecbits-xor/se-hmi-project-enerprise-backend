import type { AuthService } from '../../auth/auth.service.js';
import type { EventMap } from '../notifications.types.js';

/**
 * Account events: a confirmed signup announces itself as its new owner. Only self-signups reach
 * `/confirm` (an invited member confirms through the invitation), so the membership found is the
 * one `/signup` created; none found, nothing to announce.
 */

export const accountEvents: EventMap<AuthService> = {
  confirm: (_args, { membership }) =>
    membership ? { type: 'account.signed_up', actor: membership, payload: {} } : null,
};
