import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  addCsQuotesResultSchema,
  addCsQuotesSchema,
  csQuoteListSchema,
  csQuoteOfferSchema,
  setCsForwardedOffersResultSchema,
  setCsForwardedOffersSchema,
  updateCsQuoteSchema,
} from './component-sourcing.vendor-quotes.schema.js';
import {
  attachBomsSchema,
  createProjectSchema,
  projectSchema,
  quotationsResponseSchema,
  selectionsResultSchema,
  setSelectionsSchema,
  updateProjectSchema,
  vendorTotalsSchema,
} from './component-sourcing.schema.js';

/** OpenAPI registration for the component-sourcing routes. */
export const registerComponentSourcingDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/component-sourcing/projects',
    tags: ['Component Sourcing'],
    summary: 'Create a project from an uploaded BOM',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createProjectSchema),
    },
    responses: {
      201: jsonResponse('Created', projectSchema),
      400: errorResponse('Invalid organization id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      409: errorResponse('One or more BOM files not found or already linked'),
      default: errorResponse('Unexpected error'),
    },
  });

  // Platform (god-mode): an admin creates a CS project FOR the customer org in the path.
  registry.registerPath({
    method: 'post',
    path: '/platform/organizations/{orgId}/component-sourcing/projects',
    tags: ['Component Sourcing'],
    summary: 'Create a component-sourcing project for a customer org — god-mode',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid() }),
      body: jsonBody(createProjectSchema),
    },
    responses: {
      201: jsonResponse('Created', projectSchema),
      400: errorResponse('Invalid organization id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a platform member'),
      404: errorResponse('Organization not found'),
      409: errorResponse('One or more BOM files not found or already linked'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/component-sourcing/projects/{projectId}',
    tags: ['Component Sourcing'],
    summary: 'Get a project',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Project', projectSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/component-sourcing/bom-files/{bomFileId}/quotations',
    tags: ['Component Sourcing'],
    summary: "Poll a BOM file's quotations (progress + per-provider offers per line)",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), bomFileId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Quotations progress and lines', quotationsResponseSchema),
      400: errorResponse('Invalid organization or BOM file id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/component-sourcing/projects/{projectId}/selections',
    tags: ['Component Sourcing'],
    summary: "Accept (or clear) vendors' forwarded quotes across a project's lines",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(setSelectionsSchema),
    },
    responses: {
      200: jsonResponse(
        'Applied selections, with any skipped lines',
        selectionsResultSchema,
      ),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/customer/orgs/{orgId}/component-sourcing/projects/{projectId}/vendor-totals',
    tags: ['Component Sourcing'],
    summary: "What each vendor's accepted lines come to — one row per PO to raise",
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
    },
    responses: {
      200: jsonResponse('Accepted totals per vendor', vendorTotalsSchema),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of the org'),
      404: errorResponse('Project not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Vendor portal: quoting a customer's BOM ------------------------------------------------
  // Every path is gated by the RFQ share (`resolveInvitedVendor`), so a 404 covers both "no such
  // project" and "not shared with you" — a vendor cannot probe for project ids.

  const vendorParams = z.object({
    orgId: z.string().uuid(),
    projectId: z.string().uuid(),
  });

  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes',
    tags: ['Component Sourcing'],
    summary: "The vendor's quoting grid for a project — its own offers only",
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams },
    responses: {
      200: jsonResponse(
        'Quotable lines, with the offers this org has entered',
        csQuoteListSchema,
      ),
      400: errorResponse('Invalid organization or project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of the org'),
      404: errorResponse('Project not found or not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes',
    tags: ['Component Sourcing'],
    summary: "Bulk add or revise the caller's prices across BOM lines",
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams, body: jsonBody(addCsQuotesSchema) },
    responses: {
      201: jsonResponse(
        'Offers written, with any skipped lines',
        addCsQuotesResultSchema,
      ),
      400: errorResponse(
        'Invalid id or body, or the quotes mix currencies (QUOTE_CURRENCY_MIXED)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a vendor member of the org'),
      404: errorResponse('Project not found or not shared with this vendor'),
      409: errorResponse(
        "The currency differs from this vendor's other quotes on the project (VENDOR_CURRENCY_MISMATCH)",
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/selection',
    tags: ['Component Sourcing'],
    summary: 'Bulk forward or withdraw offers to the customer — org owner only',
    security: [{ bearerAuth: [] }],
    request: { params: vendorParams, body: jsonBody(setCsForwardedOffersSchema) },
    responses: {
      200: jsonResponse('Forwards applied', setCsForwardedOffersResultSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of the vendor org'),
      404: errorResponse('Project not found or not shared with this vendor'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/vendor/orgs/{orgId}/component-sourcing/projects/{projectId}/quotes/{offerId}',
    tags: ['Component Sourcing'],
    summary: 'Modify one offer — its author, or an org owner',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorParams.extend({ offerId: z.string().uuid() }),
      body: jsonBody(updateCsQuoteSchema),
    },
    responses: {
      200: jsonResponse('The updated offer', csQuoteOfferSchema),
      400: errorResponse('Invalid id or request body'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not the offer author, and not an org owner'),
      404: errorResponse('Project or offer not found'),
      409: errorResponse(
        'The customer has accepted this quote (OFFER_ACCEPTED), or the currency differs from this ' +
          "vendor's other quotes on the project (VENDOR_CURRENCY_MISMATCH)",
      ),
      default: errorResponse('Unexpected error'),
    },
  });
  registry.registerPath({
    method: 'patch',
    path: '/customer/orgs/{orgId}/component-sourcing/projects/{projectId}',
    tags: ['Component Sourcing'],
    summary: 'Reshape a project before it is sent out',
    description:
      'Rename the project, change per-board line quantities, and drop lines \u2014 all in one ' +
      'transaction, because that is one decision made in one sitting. ' +
      'Every field is optional and at least one must be present. ' +
      'Nothing is applied if the body names a line that is not on this project. ' +
      '\u26a0\ufe0f Refused once the project has been shared with a vendor (PROJECT_SHARED). ' +
      'A vendor quotes against specific quantities, so a line that moved afterwards would leave ' +
      'their price describing a different order. The lock is set by the SHARE action, not by ' +
      'the platform vendor every project gets as a recipient at creation, and removing ' +
      'recipients does not lift it. ' +
      '\u26a0\ufe0f BOM files are NOT managed here. Add one with the BOM upload endpoint and ' +
      'attach it to the project; remove one with the upload delete, which takes that file\u2019s ' +
      'line items with it. ' +
      'Currently enabled for the platform vendor only (PROJECT_UPDATE_NOT_ENABLED); it opens to ' +
      'every customer once the behaviour has been proven on one tenant.',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(updateProjectSchema),
    },
    responses: {
      200: jsonResponse('The project as it now stands', projectSchema),
      400: errorResponse('Invalid ids, or a body that changes nothing'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of the org, or editing is not enabled for it ' +
          '(PROJECT_UPDATE_NOT_ENABLED)',
      ),
      404: errorResponse(
        'Project not found, or the body names lines that are not on it (LINE_NOT_ON_PROJECT)',
      ),
      409: errorResponse('The project has been shared and is frozen (PROJECT_SHARED)'),
      default: errorResponse('Unexpected error'),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/customer/orgs/{orgId}/component-sourcing/projects/{projectId}/bom-files',
    tags: ['Component Sourcing'],
    summary: 'Attach already-uploaded BOM files to an existing project',
    description:
      'Claims one or more unattached BOM files for this project and creates their line items. ' +
      'Takes ids, not bytes: upload the file through the BOM upload endpoint first. ' +
      '\u26a0\ufe0f Lines are read from the file\u2019s `updatedBom` \u2014 the frontend-normalised ' +
      'parse \u2014 not from the raw extraction. Attaching before that has been written succeeds ' +
      'and attaches a file with NO lines. ' +
      'A file already on another project is refused (BOM_NOT_LINKABLE), and nothing is attached ' +
      'unless every id in the body could be claimed. ' +
      'With the BOM upload delete \u2014 which removes that file\u2019s line items with it \u2014 ' +
      'this covers replacing a BOM, adding a second, and buying more than the original listed. ' +
      'New lines join the enrichment queue exactly as they do at project creation, so an ' +
      'attached BOM is priced the same way as the one the project started with. ' +
      'Refused once the project has been shared (PROJECT_SHARED), on the same terms as PATCH. ' +
      'Currently enabled for the platform vendor only (PROJECT_UPDATE_NOT_ENABLED).',
    security: [{ bearerAuth: [] }],
    request: {
      params: z.object({ orgId: z.string().uuid(), projectId: z.string().uuid() }),
      body: jsonBody(attachBomsSchema),
    },
    responses: {
      201: jsonResponse('The project, with the attached BOMs', projectSchema),
      400: errorResponse('Invalid ids or an empty list'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member, or editing is not enabled (PROJECT_UPDATE_NOT_ENABLED)',
      ),
      404: errorResponse('Project not found'),
      409: errorResponse(
        'A BOM is missing, cross-org, or already on another project (BOM_NOT_LINKABLE), ' +
          'or the project has been shared and is frozen (PROJECT_SHARED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
