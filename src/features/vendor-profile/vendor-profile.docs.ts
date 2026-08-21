import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { VENDOR_SERVICE_CATEGORIES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createVendorProfileSchema,
  updateVendorProfileSchema,
  vendorProfileSchema,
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
      "the caller's own org, and `vendorVerified` is platform-driven.",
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
};
