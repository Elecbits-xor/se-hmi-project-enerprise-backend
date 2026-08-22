import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonResponse } from '../../docs/helpers.js';
import { ORG_FACES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  documentDetailSchema,
  documentListSchema,
  listDocumentsQuerySchema,
} from './documents.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const idParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });

/**
 * What each face calls its own files, for the summaries. The paths themselves are generated
 * from ORG_FACES rather than written out per tree, so a router mounted on a second tree
 * cannot end up live but undocumented — which is exactly what happened when the vendor mount
 * was added and these entries still named only the customer path.
 */
const FACE_LABELS: Record<(typeof ORG_FACES)[number], string> = {
  customer: 'customer-side',
  vendor: 'vendor-side',
};

/**
 * OpenAPI registration for the general document store, on every tree it is mounted under.
 *
 * Read-only: uploading AND deleting are documented on the shared upload routes
 * (POST / DELETE /{portal}/orgs/{orgId}/uploads/{fileType}), not here.
 */
export const registerDocumentsDocs = (registry: OpenAPIRegistry): void => {
  for (const face of ORG_FACES) {
    const base = `/${face}/orgs/{orgId}/documents`;
    const label = FACE_LABELS[face];

    registry.registerPath({
      method: 'get',
      path: base,
      tags: ['Documents'],
      summary: `List the org's ${label} documents (project / kind / search filters, paged)`,
      description:
        `Every ${label} file the org has stored, newest first — the KYC papers gathered at ` +
        'onboarding, the invoices and inward invoices a project accumulates stage by stage, ' +
        'and the BOM / Gerber / Pick & Place uploads, which are recorded here as well as in ' +
        "their own tables. Filter by `projectId` for one project's paperwork, by `kind` " +
        '(`bom`, `gerber`, `pnp`, or whatever a document was uploaded as), or by `search` ' +
        'over the original filename.\n\n' +
        'Scoped to the org AND to this face. One company can hold both, and its two sides ' +
        "never see each other's files: a document is filed under the portal its upload " +
        'arrived through, and every read is bounded by that. So the same organization asked ' +
        'through the other tree returns a different set, not a superset.',
      security: [{ bearerAuth: [] }],
      request: { params: orgParam, query: listDocumentsQuerySchema },
      responses: {
        200: jsonResponse('A page of documents', documentListSchema),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/{id}`,
      tags: ['Documents'],
      summary: 'Get one document with a download URL',
      description:
        'The stored metadata plus `downloadUrl`, a presigned link valid for a few minutes. ' +
        'The link is minted per request and never stored — the signature is the ' +
        'authorization, so it is deliberately short-lived.\n\n' +
        `A document belonging to the org's other face reads as **404**, not 403: from this ` +
        'tree it does not exist, and saying otherwise would confirm it does.',
      security: [{ bearerAuth: [] }],
      request: { params: idParam },
      responses: {
        200: jsonResponse('The document and its download link', documentDetailSchema),
        400: errorResponse('Invalid document id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Document not found on this face'),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
