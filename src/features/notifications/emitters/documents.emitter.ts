import type { DocumentsService } from '../../documents/documents.service.js';
import type { EventMap } from '../notifications.types.js';

/**
 * Document events: a share announces itself to each org it added. The service returns the
 * file's whole audience, so the orgs this call named are picked out of it, on the face each was
 * shared with. A share made from the platform face announces nothing (out of scope).
 */

export const documentEvents: EventMap<DocumentsService> = {
  shareDocument: ([actor, documentId, input], result) => {
    if (actor.portalType === 'platform') return null;
    const named = new Set(input.audienceOrgIds);
    const audiences = [
      ...new Map(
        result.shares
          .filter(
            (s) => s.project.id === input.projectId && named.has(s.sharedWithOrg.id),
          )
          .map((s) => [
            `${s.sharedWithOrg.id}:${s.sharedWithPortal}`,
            { orgId: s.sharedWithOrg.id, portalType: s.sharedWithPortal },
          ]),
      ).values(),
    ];
    if (audiences.length === 0) return null;
    return {
      type: 'document.shared',
      actor: {
        membershipId: actor.membershipId,
        orgId: actor.orgId,
        portalType: actor.portalType,
      },
      payload: { documentId, projectId: input.projectId, audiences },
    };
  },
};
