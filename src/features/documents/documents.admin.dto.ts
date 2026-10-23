import type { PortalType } from '../../shared/constants/constants.js';
import type { AdminDocument, DocumentSide } from './documents.admin.schema.js';
import type { Document } from './documents.schema.js';

/**
 * Pure mappers for the admin document list. The row itself is the portal's (`toDocument` /
 * `toSharedDocument`); all this adds is the side it came from.
 */

/** Only the two org faces reach the admin list, so anything but the vendor face is the buyer. */
export const sideOfFace = (portalType: PortalType): DocumentSide =>
  portalType === 'vendor' ? 'sales' : 'purchase';

export const toAdminDocument = (
  doc: Document,
  portalType: PortalType,
): AdminDocument => ({
  ...doc,
  side: sideOfFace(portalType),
});
