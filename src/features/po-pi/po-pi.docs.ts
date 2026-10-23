import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  issuePiSchema,
  issuePoSchema,
  piResponseSchema,
  poPiAgreementListSchema,
  poPiAgreementSchema,
  poPiGeneratedDocumentSchema,
  poPiListQuerySchema,
  poPiListSchema,
  poResponseSchema,
} from './po-pi.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });
const projectParam = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

/** The `:kind` path param, documented once for both mounts. */
const documentKindParam = z.enum(['po', 'pi']).openapi({
  description: 'Which paper to download: `po` or `pi`.',
});

const customerDocumentParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  vendorOrgId: z
    .string()
    .uuid()
    .openapi({
      description:
        'The vendor whose agreement to download. A project carries one agreement per vendor, ' +
        'so this names which.',
    }),
  kind: documentKindParam,
});

const vendorDocumentParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  kind: documentKindParam,
});

/** The shared prose, so the two mounts cannot describe the same behaviour differently. */
const DOCUMENT_DESCRIPTION =
  'Returns a **short-lived presigned S3 URL** for the generated PDF, rendering it first if ' +
  'there is nothing stored or if what is stored is out of date.\n\n' +
  'Staleness is decided by a hash of the document model the template renders — not by ' +
  '`updatedAt` — so the file can never drift from what the agreement says, and no mutation ' +
  'site has to remember to invalidate anything. `regenerated` reports which path was taken.\n\n' +
  '**The PDF freezes once the agreement is answered.** Past `po_accepted` the stored file is ' +
  'the record and is served unchanged even if the underlying quote later moves: regenerating ' +
  'the PDF of a purchase order somebody accepted would change the document they agreed to. An ' +
  'agreement that has nothing stored still generates once, whatever its status.\n\n' +
  'The PO is owned by the customer and the PI by the vendor; each is cross-shared to the other ' +
  'side and self-shared onto the project, so **both parties can download both papers** and both ' +
  "find them in the project's file room.";

/** OpenAPI registration for the PO→PI approval routes (customer + vendor). */
export const registerPoPiDocs = (registry: OpenAPIRegistry): void => {
  // --- Customer ---
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/po',
    tags: ['PO/PI'],
    summary: "List the customer's PO/PI agreements (paged)",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: poPiListQuerySchema },
    responses: {
      200: jsonResponse('A page of PO/PI agreements', poPiListSchema),
      400: errorResponse('Invalid query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/po/projects/{projectId}',
    tags: ['PO/PI'],
    summary:
      'Issue the PO for a project (owner) — auto-generated from the accepted offer',
    description:
      'Requires an accepted offer on the project and no other active agreement. The buyer ' +
      'selects a billing profile (+ optional shipping address), which is validated and frozen ' +
      'onto the agreement. Issuing a PO locks the offer (it can no longer be un-selected until ' +
      'the agreement goes terminal).\n\n' +
      'The PO is numbered from the **buyer’s own series** — `PO-2026-27-00023`, restarting each ' +
      'financial year. A PO that was rejected and is raised again **keeps its number**: it is ' +
      'the same commitment revised, and a new one would strand the reference already quoted to ' +
      'the vendor.\n\n' +
      'Agreements numbered before the series was unified still read `PO/2026-27/0023`; both ' +
      'shapes are valid values of `poNumber` until those are reissued.\n\n' +
      'Both the billing profile and the address must be **complete enough to print**: legal name, ' +
      'tax id, line 1, city, state, state code and postal code on the profile; line 1, city, ' +
      'state, state code and postal code on the address. A missing field is a **422** whose ' +
      '`details.missing` lists each one as `{ field, label }`, so a client can point at its own ' +
      'form rather than saying "incomplete". The check runs at ISSUE, not when the profile is ' +
      'saved — an address kept for a courier does not need a GSTIN until it is about to be ' +
      'printed on a tax document. Agreements issued before this rule existed are not ' +
      'revisited.\n\n' +
      '**Terms & conditions** are chosen by **id** (`buyerTermsId`) from the org\u2019s own sets — ' +
      '`GET /{portal}/orgs/{orgId}/terms` — never posted as text. The chosen set is frozen onto ' +
      'the agreement, so editing or retiring it afterwards never rewrites a document already ' +
      'issued. **Required**: a formal commitment issued under no stated terms is a document ' +
      'nobody can point at later, so an org with none must write a set before it can issue. ' +
      'Omitting it is a 400. The server does not fall back to the default — preselecting it ' +
      'is the form’s job. An id belonging to another org, or to the other kind, is a 404 ' +
      '`PO_PI_TERMS_NOT_FOUND`.',
    security: [{ bearerAuth: [] }],
    request: { params: projectParam, body: jsonBody(issuePoSchema) },
    responses: {
      201: jsonResponse('The PO/PI agreement', poPiAgreementSchema),
      400: errorResponse('Invalid id, or unsupported project kind'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner of the organization'),
      404: errorResponse(
        'Project not found, PO_PI_BILLING_PROFILE_NOT_FOUND, PO_PI_SHIPPING_ADDRESS_NOT_FOUND, or PO_PI_TERMS_NOT_FOUND',
      ),
      409: errorResponse(
        'No accepted quote, a PO/PI is already active, QUOTE_CURRENCY_MIXED — the vendor quoted in more than one currency — or, on a box build, production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      422: errorResponse(
        'PO_PI_BILLING_PROFILE_INCOMPLETE or PO_PI_SHIPPING_ADDRESS_INCOMPLETE — details.missing names each field',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/po/projects/{projectId}',
    tags: ['PO/PI'],
    summary: 'Every PO/PI agreement on the project (customer)',
    security: [{ bearerAuth: [] }],
    request: { params: projectParam },
    responses: {
      200: jsonResponse(
        'Every agreement on the project — one per vendor; empty if none raised',
        poPiAgreementListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('Project not found'),
      409: errorResponse(
        'QUOTE_CURRENCY_MIXED — a component-sourcing vendor quoted this project in more than one currency',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/po/projects/{projectId}/pi-response',
    tags: ['PO/PI'],
    summary: 'Accept or reject the PI (owner)',
    description:
      'Accept → the deal is set and checkout is enabled. Reject → terminal (a `rejectionNote` ' +
      'is required); the customer re-selects an offer.',
    security: [{ bearerAuth: [] }],
    request: { params: projectParam, body: jsonBody(piResponseSchema) },
    responses: {
      200: jsonResponse('The updated agreement', poPiAgreementSchema),
      400: errorResponse('Invalid id / body (rejectionNote required to reject)'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner of the organization'),
      404: errorResponse('No PO/PI awaiting a response'),
      409: errorResponse(
        'Stale (not awaiting your response), the accepted offer changed, or, on a box build, production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/po/projects/{projectId}/vendors/{vendorOrgId}/documents/{kind}',
    tags: ['PO/PI'],
    summary: 'Download the generated PO or PI (customer)',
    description: DOCUMENT_DESCRIPTION,
    security: [{ bearerAuth: [] }],
    request: { params: customerDocumentParams },
    responses: {
      200: jsonResponse(
        'The stored or freshly generated document',
        poPiGeneratedDocumentSchema,
      ),
      400: errorResponse('Invalid project id, vendor id or document kind'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('No project, or no agreement with that vendor'),
      409: errorResponse('The proforma invoice has not been issued yet (PI_NOT_ISSUED)'),
      503: errorResponse('PDF rendering is not configured (PDF_RENDERER_UNAVAILABLE)'),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Vendor ---
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/po',
    tags: ['PO/PI'],
    summary: "The vendor's PO inbox (paged)",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, query: poPiListQuerySchema },
    responses: {
      200: jsonResponse('A page of PO/PI agreements', poPiListSchema),
      400: errorResponse('Invalid query parameter'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/po/projects/{projectId}',
    tags: ['PO/PI'],
    summary: 'One PO/PI agreement (vendor)',
    security: [{ bearerAuth: [] }],
    request: { params: projectParam },
    responses: {
      200: jsonResponse('The PO/PI agreement', poPiAgreementSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('The project is no longer shared with your organization'),
      404: errorResponse('No PO/PI for this project / not shared with this vendor'),
      409: errorResponse(
        'QUOTE_CURRENCY_MIXED — a component-sourcing vendor quoted this project in more than one ' +
          'currency; or, on a box build, the vendor has not approved every requirement section ' +
          '(REQUIREMENTS_NOT_APPROVED, with details.unapproved)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/po/projects/{projectId}/po-response',
    tags: ['PO/PI'],
    summary: 'Accept or reject the PO (owner)',
    description:
      'Accept → the vendor may then issue the PI. Reject → terminal (a `rejectionNote` is ' +
      'required); the customer re-selects. ' +
      'For a BOX BUILD project the vendor must have approved every requirement section (409, REQUIREMENTS_NOT_APPROVED, with details.unapproved). Other project kinds are unaffected. That gate applies to ACCEPT only — rejecting is never ' +
      'gated, since it is the only exit from po_issued and a live agreement freezes the customer ' +
      'as well (no new PO, no switching the accepted quote, no section edits, no checkout).',
    security: [{ bearerAuth: [] }],
    request: { params: projectParam, body: jsonBody(poResponseSchema) },
    responses: {
      200: jsonResponse('The updated agreement', poPiAgreementSchema),
      400: errorResponse('Invalid id / body (rejectionNote required to reject)'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner / project no longer shared'),
      404: errorResponse('No PO for this project'),
      409: errorResponse(
        'Stale — not awaiting your response; or, on a box build ACCEPT, the vendor has not ' +
          'approved every requirement section (REQUIREMENTS_NOT_APPROVED). A reject is not gated',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/po/projects/{projectId}/pi',
    tags: ['PO/PI'],
    summary: 'Issue the PI (owner)',
    description:
      "The vendor selects one of its billing profiles; the profile's tax id is frozen onto the " +
      'agreement as the seller identity. ' +
      'For a BOX BUILD project the vendor must have approved every requirement section (409, REQUIREMENTS_NOT_APPROVED, with details.unapproved). Other project kinds are unaffected.\n\n' +
      'Issuing the PI allocates `piNumber` from the **vendor’s own series** — `PI-2026-27-00007`, ' +
      'restarting each financial year, and unrelated to the PO number, which belongs to the ' +
      'buyer. Re-issuing **keeps the number**, for the same reason a re-issued PO does. It stays ' +
      'null on agreements whose PI was issued before numbering existed.\n\n' +
      'The vendor also names **`shipFromAddressId`** — one of its own `shipping` or `registered` ' +
      'addresses, never a `facility`, which records where a building stands rather than where a ' +
      'consignment departs from. The whole billing profile and the ship-from address are frozen ' +
      'onto the agreement as `sellerBillingSnapshot` / `sellerShipFromSnapshot`, the mirror of ' +
      'the buyer side frozen at PO-issue. Both are re-frozen on a re-issue, unlike `piNumber`: a ' +
      'vendor who corrected their address between a rejected PI and this one meant it to show.\n\n' +
      'Both the billing profile and the address must be **complete enough to print**: legal name, ' +
      'tax id, line 1, city, state, state code and postal code on the profile; line 1, city, ' +
      'state, state code and postal code on the address. A missing field is a **422** whose ' +
      '`details.missing` lists each one as `{ field, label }`, so a client can point at its own ' +
      'form rather than saying "incomplete". The check runs at ISSUE, not when the profile is ' +
      'saved — an address kept for a courier does not need a GSTIN until it is about to be ' +
      'printed on a tax document. Agreements issued before this rule existed are not ' +
      'revisited.\n\n' +
      '**Terms & conditions** are chosen by **id** (`sellerTermsId`) from the org\u2019s own sets — ' +
      '`GET /{portal}/orgs/{orgId}/terms` — never posted as text. The chosen set is frozen onto ' +
      'the agreement, so editing or retiring it afterwards never rewrites a document already ' +
      'issued. **Required**: a formal commitment issued under no stated terms is a document ' +
      'nobody can point at later, so an org with none must write a set before it can issue. ' +
      'Omitting it is a 400. The server does not fall back to the default — preselecting it ' +
      'is the form’s job. An id belonging to another org, or to the other kind, is a 404 ' +
      '`PO_PI_TERMS_NOT_FOUND`.',
    security: [{ bearerAuth: [] }],
    request: { params: projectParam, body: jsonBody(issuePiSchema) },
    responses: {
      201: jsonResponse('The updated agreement', poPiAgreementSchema),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not an owner / project no longer shared'),
      404: errorResponse(
        'No PO for this project, PO_PI_BILLING_PROFILE_NOT_FOUND, PO_PI_SHIP_FROM_ADDRESS_NOT_FOUND, or PO_PI_TERMS_NOT_FOUND',
      ),
      409: errorResponse(
        'Stale — the PO is not accepted; or, on a box build, the vendor has not approved every ' +
          'requirement section (REQUIREMENTS_NOT_APPROVED)',
      ),
      422: errorResponse(
        'PO_PI_BILLING_PROFILE_INCOMPLETE or PO_PI_SHIP_FROM_ADDRESS_INCOMPLETE — details.missing names each field',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/po/projects/{projectId}/documents/{kind}',
    tags: ['PO/PI'],
    summary: 'Download the generated PO or PI (vendor)',
    description:
      DOCUMENT_DESCRIPTION +
      '\n\nGated on the vendor still holding the RFQ, not on its readiness to commit: reading ' +
      'the purchase order is not accepting it, so a box build vendor with sections still to ' +
      'approve can read the PO it is being asked to accept.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorDocumentParams },
    responses: {
      200: jsonResponse(
        'The stored or freshly generated document',
        poPiGeneratedDocumentSchema,
      ),
      400: errorResponse('Invalid project id or document kind'),
      401: errorResponse('Not authenticated'),
      403: errorResponse('Not a member of the organization'),
      404: errorResponse('No agreement, or this vendor was never invited to the project'),
      409: errorResponse('The proforma invoice has not been issued yet (PI_NOT_ISSUED)'),
      503: errorResponse('PDF rendering is not configured (PDF_RENDERER_UNAVAILABLE)'),
      default: errorResponse('Unexpected error'),
    },
  });
};
