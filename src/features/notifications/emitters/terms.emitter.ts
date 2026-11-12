import type { OrgTermsService } from '../../org-terms/org-terms.service.js';
import type { EventMap } from '../notifications.types.js';

/**
 * Terms events: a new set of terms announces itself to the org that saved it. Purchase terms
 * belong to the customer face and sales terms to the vendor face — the same mapping `kindFor`
 * makes on the way in.
 */

export const termsEvents: EventMap<OrgTermsService> = {
  create: ([orgId, kind, , membershipId], terms) => ({
    type: 'terms.created',
    actor: {
      membershipId,
      orgId,
      portalType: kind === 'purchase' ? 'customer' : 'vendor',
    },
    payload: { termsId: terms.id, kind: terms.kind, title: terms.title },
  }),
};
