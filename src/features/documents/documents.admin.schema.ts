import { z } from '../../shared/zod.js';
import {
  documentListSchema,
  documentSchema,
  listDocumentsQuerySchema,
} from './documents.schema.js';

/**
 * Request + response schemas for the admin console's document list — one list over an org's
 * two faces. Built on the portal schemas rather than beside them, so a field added to a
 * document reaches this list without a second edit.
 */

/**
 * Which side of the org a file belongs to, in the console's words: `purchase` is the customer
 * face (the projects it buys for), `sales` the vendor face (the RFQs it quotes).
 */
export const DOCUMENT_SIDES = ['purchase', 'sales'] as const;
export type DocumentSide = (typeof DOCUMENT_SIDES)[number];

/**
 * The portal list's query plus `side`. Omitting `side` reads both faces as one list; naming one
 * narrows to it. `source` still picks the drive and is never mixed: what this list merges is
 * the two faces, not the two drives.
 */
export const listAdminDocumentsQuerySchema = listDocumentsQuerySchema.extend({
  side: z.enum(DOCUMENT_SIDES).optional(),
});

export type ListAdminDocumentsQuery = z.infer<typeof listAdminDocumentsQuerySchema>;

/**
 * A portal list row plus the side it was read from. A merged list cannot leave that to the tab
 * that asked, and the client needs it to send a download to the right tree.
 */
export const adminDocumentSchema = documentSchema
  .extend({ side: z.enum(DOCUMENT_SIDES) })
  .openapi('AdminDocument');

export type AdminDocument = z.infer<typeof adminDocumentSchema>;

/** A page of admin rows plus the paging envelope every list returns. */
export const adminDocumentListSchema = z
  .object({
    documents: z.array(adminDocumentSchema),
    pagination: documentListSchema.shape.pagination,
  })
  .openapi('AdminDocumentList');

export type AdminDocumentList = z.infer<typeof adminDocumentListSchema>;
