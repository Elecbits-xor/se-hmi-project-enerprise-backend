import type { InvitationRow } from './invitations.repository.js';
import type { Invitation } from './invitations.types.js';

/**
 * Row -> response DTO mapper for invitations. Pure, no I/O — the one place an
 * invitations row becomes the API `Invitation` shape. (The `preview` response
 * aggregates several sources, so it stays assembled in the service.)
 */
export const toInvitation = (inv: InvitationRow): Invitation => ({
  id: inv.id,
  orgId: inv.orgId,
  email: inv.email,
  role: inv.role,
  portalType: inv.portalType,
  status: inv.status,
  expiresAt: inv.expiresAt.toISOString(),
  acceptedAt: inv.acceptedAt?.toISOString() ?? null,
  createdAt: inv.createdAt.toISOString(),
});
