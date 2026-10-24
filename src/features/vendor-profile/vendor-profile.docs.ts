import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { VENDOR_SERVICE_CATEGORIES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createVendorProfileSchema,
  listVendorProfilesQuerySchema,
  platformVendorProfileSchema,
  rejectVendorProfileSchema,
  updateVendorProfileSchema,
  vendorOverviewSchema,
  vendorProfileSchema,
  vendorReviewListSchema,
} from './vendor-profile.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });

const BASE = '/vendor/orgs/{orgId}/profile';

// Listed in the descriptions so the accepted keys are visible without reading the schema.
const CATEGORIES = VENDOR_SERVICE_CATEGORIES.map((c) => `\`${c}\``).join(', ');

// Repeated on create and update: the two rules a client is most likely to get wrong.
const CONVENTIONS =
  'An empty string is NOT an accepted "not filled in" value — send `null` or omit the ' +
  'field, or validation rejects the whole request. Every document field is an ARRAY of ' +
  'file references `{ documentId?, name?, fileKey? }`. The one exception is ' +
  '`documents.keyDocumentsLinks`, which is an array of plain URL strings — those are links ' +
  'we do not store, not files.';

/**
 * OpenAPI registration for the vendor's own profile. One resource at the org root: the
 * `vendor_profiles` row (its seven jsonb sections) plus the vendor's active service
 * offerings, which are separate `vendor_service_offerings` rows returned inline.
 *
 * Vendor tree only — the profile belongs to an org's vendor face, and `loadMembership`
 * resolves the caller's membership for the bound portal, so a customer-side member of a
 * two-faced org never reaches it. OWNER-ONLY throughout, reads included: the profile is the
 * company's commercial and financial identity. The full contract, including the
 * field-by-field mapping the frontend works from, is in docs/16.
 */
export const registerVendorProfileDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: BASE,
    tags: ['Vendor Profile'],
    summary: 'Create the vendor profile and its service offerings — owner',
    description:
      'One profile per organization: a second create is a `409`. The descriptive data is ' +
      'grouped into seven sections under `common` (`basicDetails`, `contacts`, ' +
      '`commercialTerms`, `compliance`, `bankDetails`, `documents`, `notes`), each ' +
      'validated strictly — an unknown or renamed key is a `400`, never silently stored. ' +
      'Every section is optional and defaults to an empty-but-well-formed value, so a bare ' +
      '`{}` creates a profile to fill in later.\n\n' +
      `${CONVENTIONS}\n\n` +
      '`services` is an object keyed by service category, so a category cannot appear twice ' +
      'and one the vendor did not pick is simply absent. Keys must come from the fixed set ' +
      `(${CATEGORIES}); anything else is a \`400\`. Each value holds that service's ` +
      'capability fields and is stored EXACTLY as sent — the key is validated, the contents ' +
      'are not.\n\n' +
      'The organization, the creating membership and the verification fields are all ' +
      "server-set: `orgId` comes from the caller's membership and is never read from the " +
      'body, and `vendorVerified` starts `false` until the platform approves. There is no ' +
      "vendor-name field — the organization's name is the vendor's, returned as `orgName`.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createVendorProfileSchema) },
    responses: {
      201: jsonResponse('The created profile with its offerings', vendorProfileSchema),
      400: errorResponse('Validation error, unknown key, or unknown service category'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      409: errorResponse('A vendor profile already exists for this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: BASE,
    tags: ['Vendor Profile'],
    summary: 'Read the vendor profile with its active service offerings — owner',
    description:
      "The org's profile, its sections, and the services it currently offers, keyed by " +
      'category. Removed services are not returned — they are kept as inactive rows, so ' +
      're-selecting a category restores its original id and details rather than creating a ' +
      'duplicate.\n\n' +
      'Owner-only, like create and update: the response carries bank details, tax numbers ' +
      'and signed NDAs, so reading it is as sensitive as writing it. A non-owner member of ' +
      'the vendor org gets a `403`.\n\n' +
      '`404` until the profile is created.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('The vendor profile', vendorProfileSchema),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      404: errorResponse('Vendor profile not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: BASE,
    tags: ['Vendor Profile'],
    summary: 'Update the vendor profile — owner',
    description:
      'Replace-per-section. A section present under `common` REPLACES that section whole, ' +
      'so send every field you want kept — an omitted field is cleared. A section absent ' +
      'from the body is left untouched. There is no field-level merge, so a form that saves ' +
      'only the field the user edited will wipe the rest of that section.\n\n' +
      `${CONVENTIONS}\n\n` +
      'Sending `services` replaces the offering set with exactly the categories in the ' +
      'object, and `{}` clears them all; omit it to leave the offerings alone. A category ' +
      'that returns after being removed keeps its original row and id.\n\n' +
      'Identity and verification fields are never accepted here: the profile is found by ' +
      "the caller's own org, and `vendorVerified` is platform-driven.\n\n" +
      'Every save is a resubmission: `verificationStage` goes back to `submitted` and ' +
      '`vendorVerified` to `false` until the platform reviews it again — whether the profile ' +
      'was `rejected` (the vendor fixing what `platformRemark` asked for) or `verified`.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(updateVendorProfileSchema) },
    responses: {
      200: jsonResponse('The updated profile with its offerings', vendorProfileSchema),
      400: errorResponse('Validation error, unknown key, or unknown service category'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      404: errorResponse('Vendor profile not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  // --- Platform review -------------------------------------------------------------------

  const PLATFORM_BASE = '/platform/organizations/{orgId}/vendor-profile';

  registry.registerPath({
    method: 'get',
    path: '/platform/vendor-profiles',
    tags: ['Platform Vendor Review'],
    summary: 'The vendor KYC review queue — platform',
    description:
      'Every vendor organization (one holding a vendor-portal membership) with where its ' +
      'profile stands: `not_submitted` (no profile yet — the default), `submitted` (pending ' +
      'review), `verified` or `rejected`. Filter with `stage`; omit it for every vendor org. ' +
      'Pending rows sort first, then the most recently saved.\n\n' +
      '`counts` holds the number of orgs in each stage plus `all`, for the filter tabs. They ' +
      'honour `search` but ignore `stage`, so every tab can show its own total.',
    security: [{ bearerAuth: [] }],
    request: { query: listVendorProfilesQuerySchema },
    responses: {
      200: jsonResponse(
        'A page of vendor orgs with per-stage counts',
        vendorReviewListSchema,
      ),
      400: errorResponse('Invalid query parameters'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No platform access'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: PLATFORM_BASE,
    tags: ['Platform Vendor Review'],
    summary: "Read a vendor org's full profile with its offerings — platform",
    description:
      'The same body the vendor reads from their own profile route, including the review ' +
      'fields (`verificationStage`, `platformRemark`, `verifiedAt`, ' +
      '`verifiedByMembershipId`). `404` with `VENDOR_PROFILE_NOT_FOUND` while the org has ' +
      'not submitted a profile.\n\n' +
      '`fileUrls` maps every stored `fileKey` the profile names (documents and service ' +
      'certificates alike) to a presigned download URL valid for a few minutes. Keys outside ' +
      "the org's own uploads are left out.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('The vendor profile', platformVendorProfileSchema),
      400: errorResponse('Invalid organization id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No platform access'),
      404: errorResponse('Organization or vendor profile not found'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${PLATFORM_BASE}/verify`,
    tags: ['Platform Vendor Review'],
    summary: 'Verify a submitted vendor profile — platform',
    description:
      'Moves a `submitted` profile to `verified`: sets `vendorVerified`, stamps `verifiedAt` ' +
      "and records the caller's platform membership as `verifiedByMembershipId`, and clears " +
      '`platformRemark`. No body. Any other stage is a `409` `VENDOR_PROFILE_NOT_PENDING` — ' +
      'which is also what the second of two reviewers deciding at once receives.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('The verified profile', vendorProfileSchema),
      400: errorResponse('Invalid organization id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No platform access'),
      404: errorResponse('Organization or vendor profile not found'),
      409: errorResponse('The profile is not waiting for review'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${PLATFORM_BASE}/reject`,
    tags: ['Platform Vendor Review'],
    summary: 'Reject a submitted vendor profile with a remark — platform',
    description:
      'Moves a `submitted` profile to `rejected` and stores `remark` as `platformRemark`, ' +
      'which the vendor is shown so they know what to fix. `vendorVerified` is `false` and ' +
      'the verified-at/by fields are cleared. When the vendor saves their profile again it ' +
      'returns to `submitted`. Any other stage is a `409` `VENDOR_PROFILE_NOT_PENDING`.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(rejectVendorProfileSchema) },
    responses: {
      200: jsonResponse('The rejected profile', vendorProfileSchema),
      400: errorResponse('Missing or empty remark, or invalid organization id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('No platform access'),
      404: errorResponse('Organization or vendor profile not found'),
      409: errorResponse('The profile is not waiting for review'),
      default: errorResponse('Unexpected error'),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/vendor/orgs/{orgId}/overview',
    tags: ['Vendor Overview'],
    summary:
      'The vendor home page: counters, recent activity and this month — vendor-overview:view',
    description:
      "One read for the vendor home page, scoped to the caller's org. Needs " +
      '`vendor-overview:view` (owners always pass); it carries counts and list rows only, never ' +
      "the profile's bank or tax data.\n\n" +
      '**Counters** use the same filters as the page each one links to: `rfqs.open` = pending + ' +
      'submitted RFQs, `needResponse` = pending; `pos.pending` = `po_issued` (awaiting the ' +
      'vendor), `piToIssue` = `po_accepted`; `orders.active` = `open` orders and `activeValue` ' +
      'their total; `shipments.readyToDispatch` = `ready_to_dispatch`, `delayed` = tracking ' +
      'status `delayed`; `customers.active` = active links, `invitesPending` = sent invites ' +
      'still `pending` or `org_selected`, `incomingInvites` = invites awaiting an owner here; ' +
      '`inventory.outOfStock` = items with no stock in any packaging; `locations` count ' +
      '`active` plants and warehouses.\n\n' +
      '**Recent lists** hold at most 5 rows, most recent first, with `total` for "View all". ' +
      'RFQ, PO and order rows are the same items those list endpoints return; orders are `open` ' +
      'ones by last update, and shipments exclude `cancelled`.\n\n' +
      '**Performance** is the current calendar month (UTC): `quoteWinRate` = `accepted` / ' +
      '(`submitted` + `accepted`) over RFQs whose status changed this month, ' +
      '`avgPoResponseHours` over POs answered this month, `paymentsReceived` = installments ' +
      "paid this month on this vendor's orders. A rate is `null` when there was nothing to " +
      'measure.\n\n' +
      '**Money** (`orders.activeValue`, `performance.paymentsReceived`) is a LIST, one entry ' +
      "per currency, each in that currency's integer minor units (paise, cents), largest " +
      'first. An order is billed in the currency it was quoted in, so a vendor selling in both ' +
      'rupees and dollars has two totals and no rate that may be used to merge them. The list ' +
      'is empty when there is nothing to report — not a zero in an assumed currency.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('The vendor overview', vendorOverviewSchema),
      400: errorResponse('Invalid organization id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a member of this vendor org, or missing vendor-overview:view',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
