import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { ORG_FACES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createDocumentSharesSchema,
  documentDetailSchema,
  documentListSchema,
  documentShareListSchema,
  getDocumentQuerySchema,
  listDocumentsQuerySchema,
} from './documents.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const idParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const shareIdParam = z.object({
  orgId: z.string().uuid(),
  id: z.string().uuid(),
  shareId: z.string().uuid(),
});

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
 * The FILE is read-only here: uploading and deleting are documented on the shared upload
 * routes (POST / DELETE /{portal}/orgs/{orgId}/uploads/{fileType}). Its AUDIENCE is not —
 * the share endpoints below are what put a file on a project and take it off again.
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
        '**`projectId` does not filter this list — it selects a different one.**\n\n' +
        `**Without it — the org's ${label} library.** Every file it has stored, newest ` +
        'first: the KYC papers gathered at onboarding, the invoices a project accumulates ' +
        'stage by stage, and the BOM / Gerber / Pick & Place uploads, which are recorded ' +
        'here as well as in their own tables.\n\n' +
        "**With it — that project's file room.** Not a subset of the library: it includes " +
        'files a vendor or platform placed on the project, which belong to THEIR org and so ' +
        'never appear in the library, and it excludes org-level papers that sit on no ' +
        'project. Requires that you can reach the project — own it, or hold its RFQ.\n\n' +
        '`source` says whose shares to count. **Omitting it means `owned`** — a list is ' +
        'never mixed. `owned` is your own (including the share behind your own upload); ' +
        "`received` is everyone else's, and is the only way to reach files shared TO you " +
        'at all, since they belong to the sharing org and the library never sees them.\n\n' +
        'The four states a two-tab client needs:\n\n' +
        '| Tab | Project filter | Call |\n' +
        '| --- | --- | --- |\n' +
        '| My drive | off | no params |\n' +
        '| My drive | on | `?projectId=P` |\n' +
        '| Shared with me | off | `?source=received` |\n' +
        '| Shared with me | on | `?projectId=P&source=received` |\n\n' +
        'The two tabs are disjoint — `received` excludes your own shares — so nothing ' +
        'needs de-duplicating client-side. Every row carries `ownerOrg`, so the second tab ' +
        'can label who sent each file without a further call. There is no per-row `source`: ' +
        'a list is never mixed, so the tab that asked already knows.\n\n' +
        '**`sharedWith` — who currently has each file, on the rows you own.** The most ' +
        'recently granted audience orgs (at most three) plus `total`, so a row renders its ' +
        'recipients and a "+4" without a call per file. One org appears once however many ' +
        'projects it holds the file on, and your own self-shares are never listed. With ' +
        '`projectId` the preview is scoped to THAT project, so a file sitting on two ' +
        'projects does not show project B’s vendor on project A’s screen.\n\n' +
        '`sharedWith` is **`null` on every `source=received` row** — who else holds someone ' +
        "else's file is not yours to enumerate, which is the same answer " +
        '`GET /documents/{id}/shares` gives a non-owner. Null rather than `[]`: an empty ' +
        'array would claim nobody has it. An owned file nobody has yet is ' +
        '`{ "orgs": [], "total": 0 }`.\n\n' +
        'Also filter by `kind` (`bom`, `gerber`, `pnp`, or whatever a document was uploaded ' +
        'as) or `search` over the original filename.\n\n' +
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
        404: errorResponse('Project not found, or not one you can reach'),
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
        'Resolves a file this org **owns**, or one **shared with it** on any project — a ' +
        'vendor can download what the customer put in front of it, and the reverse. ' +
        '`ownerOrg` says whose file it is.\n\n' +
        'There is deliberately **no `sharedWith`** here — the list carries that preview, and ' +
        'this route exists to mint a download link. Who currently has the file is ' +
        '`GET /documents/{id}/shares`.\n\n' +
        '`?disposition=attachment` signs the link to be **saved** under the original filename. ' +
        'Without it the object is served as stored, so a PDF or image opens inline — what an ' +
        'in-page viewer wants, and a page change for a download button.\n\n' +
        'Revoking a share stops the NEXT request, not a link already handed out: a ' +
        'presigned URL lives until it expires and cannot be recalled.\n\n' +
        `A document belonging to the org's other face reads as **404**, not 403: from this ` +
        'tree it does not exist, and saying otherwise would confirm it does.',
      security: [{ bearerAuth: [] }],
      request: { params: idParam, query: getDocumentQuerySchema },
      responses: {
        200: jsonResponse('The document and its download link', documentDetailSchema),
        400: errorResponse('Invalid document id, or an unknown disposition'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Document not found on this face'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/{id}/content`,
      tags: ['Documents'],
      summary: "Stream one document's bytes inline",
      description:
        'The file itself, served `inline` with its stored content type, for screens that ' +
        'render a document in place (a PDF viewer, the Gerber and STEP renderers). Those ' +
        'fetch from the browser, and a presigned S3 link is unreadable there because the ' +
        'bucket sends no CORS headers; this route is reachable from the portal like any other.\n\n' +
        'Same access as `GET {id}`: a file this org owns, or one shared with it. A document ' +
        "belonging to the org's other face reads as **404**.",
      security: [{ bearerAuth: [] }],
      request: { params: idParam },
      responses: {
        200: {
          description: 'The file, inline',
          content: {
            'application/octet-stream': {
              schema: z.string().openapi({ type: 'string', format: 'binary' }),
            },
          },
        },
        400: errorResponse('Invalid document id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Document not found on this face'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'post',
      path: `${base}/{id}/shares`,
      tags: ['Documents'],
      summary: 'Put a document on a project for one or more orgs',
      description:
        'Places a file you own on a project so named orgs can see it there. A document ' +
        'carries no project of its own — this row IS the link — so the same file can sit on ' +
        'several projects, and be withdrawn from one without touching the others.\n\n' +
        '**Audiences are named by org; the face is derived, never sent.** On a given ' +
        'project an org is either the customer who owns it or a vendor holding its RFQ, and ' +
        'cannot be both, so there is no portal field to get wrong.\n\n' +
        'Who you may name: a customer may name itself or any org currently on the RFQ; a ' +
        'vendor may name itself or the customer — never another vendor, which is refused ' +
        'with **403**. Naming yourself is normal and is how a file reaches a project at all.' +
        '\n\n' +
        'Repeating a share is an upsert, not an error; only the note changes. The response ' +
        "is the file's WHOLE audience, the same shape the GET returns, so no re-fetch is " +
        'needed.',
      security: [{ bearerAuth: [] }],
      request: {
        params: idParam,
        body: jsonBody(createDocumentSharesSchema),
      },
      responses: {
        201: jsonResponse(
          "The file's full audience after the change",
          documentShareListSchema,
        ),
        400: errorResponse('Invalid body or document id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('A vendor may only share with the project owner'),
        404: errorResponse('Document, project, or audience not reachable'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'get',
      path: `${base}/{id}/shares`,
      tags: ['Documents'],
      summary: 'Who else currently has this document',
      description:
        'Every grant this org has made on this file to SOMEONE ELSE, across all projects. ' +
        'Scoped to the org that granted them: a recipient cannot enumerate who else holds a ' +
        "file, and no org can read another's grants.\n\n" +
        'Your own shares are not listed. Placing a file on a project writes a share to ' +
        'yourself — that is how it sits there — but you are not an audience for your own ' +
        'file, so it would only be noise, once per project.\n\n' +
        'Not paged — an audience is a handful of orgs, not a page.',
      security: [{ bearerAuth: [] }],
      request: { params: idParam },
      responses: {
        200: jsonResponse('The grants on this document', documentShareListSchema),
        400: errorResponse('Invalid document id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Document not found on this face'),
        default: errorResponse('Unexpected error'),
      },
    });

    registry.registerPath({
      method: 'delete',
      path: `${base}/{id}/shares/{shareId}`,
      tags: ['Documents'],
      summary: 'Withdraw one grant',
      description:
        "Ends one org's access. **The file is untouched** — it stays in your library and " +
        'on any other project you put it on; only this grant goes. That is the point of the ' +
        'share being a row of its own rather than a column on the file.\n\n' +
        'Scoped to the org that granted it, so a recipient cannot delete its own access ' +
        'away. A link already presigned stays valid until it expires.',
      security: [{ bearerAuth: [] }],
      request: { params: shareIdParam },
      responses: {
        204: { description: 'Withdrawn' },
        400: errorResponse('Invalid share id'),
        401: errorResponse('Missing, invalid, or expired token'),
        403: errorResponse('Not a member of this organization'),
        404: errorResponse('Share not found, or not yours to withdraw'),
        default: errorResponse('Unexpected error'),
      },
    });
  }
};
