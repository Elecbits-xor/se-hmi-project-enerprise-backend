import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { z } from '../../shared/zod.js';
import {
  createVendorProfileSchema,
  updateVendorProfileSchema,
  vendorProfileSchema,
} from './vendor-profile.schema.js';

const orgParam = z.object({ orgId: z.string().uuid() });

const BASE = '/vendor/orgs/{orgId}/profile';

/**
 * OpenAPI registration for the vendor's own profile. One resource at the org root: the
 * `vendor_profiles` row (its six jsonb sections) plus the vendor's active service offerings,
 * which are separate `vendor_service_offerings` rows returned inline.
 *
 * Vendor tree only — the profile belongs to an org's vendor face, and `loadMembership`
 * resolves the caller's membership for the bound portal, so a customer-side member of a
 * two-faced org never reaches it.
 */
export const registerVendorProfileDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'post',
    path: BASE,
    tags: ['Vendor Profile'],
    summary: 'Create the vendor profile and its service offerings — owner',
    description:
      'One profile per organization: a second create is a `409`. The descriptive data is ' +
      'grouped into six sections under `common` (`basicDetails`, `contacts`, ' +
      '`commercialTerms`, `compliance`, `documents`, `notes`), each validated strictly — an ' +
      'unknown or renamed key is a `400`, never silently stored. Every section is optional ' +
      'and defaults to an empty-but-well-formed value, so a profile can be created bare and ' +
      'filled in later.\n\n' +
      '`services` is the list of service categories this vendor offers; each carries its own ' +
      'free-form `details` object. Categories are normalized (trimmed, lowercased, spaces to ' +
      'underscores) so casing variants collapse to one value, and duplicates within the ' +
      'request are rejected after that normalization.\n\n' +
      'The organization, the creating membership, and the verification fields are all ' +
      "server-set — `orgId` comes from the caller's membership and is never read from the " +
      'body, and `vendorVerified` starts `false` until the platform approves.',
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(createVendorProfileSchema) },
    responses: {
      201: jsonResponse('The created profile with its offerings', vendorProfileSchema),
      400: errorResponse('Validation error, or an unknown key in a section'),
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
    summary: 'Read the vendor profile with its active service offerings',
    description:
      "The org's profile, its six sections, and the services it currently offers. Removed " +
      'services are not returned — they are kept as inactive rows so re-selecting a category ' +
      'restores its original id and details rather than creating a duplicate.\n\n' +
      'Open to any member of the vendor org. `404` until the profile is created, which is an ' +
      "owner's action.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam },
    responses: {
      200: jsonResponse('The vendor profile', vendorProfileSchema),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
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
      'Replace-per-section. A section present under `common` REPLACES that section whole, so ' +
      'send every field you want kept — omitting one clears it. A section absent from the ' +
      'body is left untouched. There is no field-level merge.\n\n' +
      '`services` behaves the same way at the list level: omit it and the offerings are left ' +
      'alone; send it and the offering set becomes exactly that list — categories in it are ' +
      'created or reactivated with the details given, and any active category missing from it ' +
      'is deactivated. Sending `[]` therefore clears every offering.\n\n' +
      'Identity and verification fields are never accepted here: the profile is found by the ' +
      "caller's own org, and `vendorVerified` is platform-driven.",
    security: [{ bearerAuth: [] }],
    request: { params: orgParam, body: jsonBody(updateVendorProfileSchema) },
    responses: {
      200: jsonResponse('The updated profile with its offerings', vendorProfileSchema),
      400: errorResponse('Validation error, or an unknown key in a section'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      404: errorResponse('Vendor profile not found'),
      default: errorResponse('Unexpected error'),
    },
  });
};
