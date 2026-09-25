import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { ORG_TERMS_STATUSES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  createOrgTermsSchema,
  orgTermsListSchema,
  orgTermsSchema,
  updateOrgTermsSchema,
} from './org-terms.schema.js';

/**
 * OpenAPI registration for an org's terms & conditions — the same four operations on the customer
 * and the vendor trees, differing only in which kind they manage.
 */

const tags = ['Terms & conditions'];
const security = [{ bearerAuth: [] }];

const orgParam = z.object({ orgId: z.string().uuid() });
const orgIdParam = z.object({ orgId: z.string().uuid(), id: z.string().uuid() });
const statusQuery = { status: z.enum(ORG_TERMS_STATUSES).optional() };

const common = {
  400: errorResponse('Invalid id or body'),
  401: errorResponse('Not authenticated'),
  default: errorResponse('Unexpected error'),
};
const ownerOnly = { 403: errorResponse('Only an owner can manage terms') };
const missing = { 404: errorResponse('ORG_TERMS_NOT_FOUND') };
const badContent = {
  422: errorResponse(
    'ORG_TERMS_CONTENT_EMPTY (nothing survived sanitising), ORG_TERMS_CONTENT_TOO_LONG, or ' +
      'ORG_TERMS_RETIRED_CANNOT_DEFAULT',
  ),
};

const WHAT_IT_IS =
  '**The terms an organization prints on the documents it issues.** An org keeps several sets — ' +
  'standard terms, terms for a large customer, terms for NRE work — and picks one **by id** when ' +
  'raising a PO or issuing a PI, exactly as it picks a billing profile. The chosen set is frozen ' +
  'onto the agreement, so editing or retiring it later never rewrites a document already ' +
  'issued.\n\n' +
  '**The kind is decided by the portal, never sent.** On the customer tree these are `purchase` ' +
  'terms, printed on the PO this org raises; on the vendor tree they are `sales` terms, printed ' +
  'on the PI it issues. An org that both buys and sells keeps one of each.\n\n' +
  '`content` is HTML, **sanitised when stored** — an allowlist of formatting tags only, no ' +
  'attributes, and **no links**. It is safe to render as received; do not sanitise it again, and ' +
  'do not expect `<a>`, `style` or `onclick` to survive a write.\n\n' +
  '`isDefault` marks the set a PO/PI form should preselect — at most one per kind. The first set ' +
  'an org creates becomes the default automatically. Retiring the default leaves the kind with ' +
  '**no** default rather than silently promoting another: wording nobody chose must not reach a ' +
  'signed document.';

/**
 * Registers both trees. `portal` is only ever `customer` or `vendor`, and the kind each manages is
 * stated in the summary so the two entries cannot be confused in the rendered document.
 */
const registerTree = (
  registry: OpenAPIRegistry,
  portal: 'customer' | 'vendor',
  kind: 'purchase' | 'sales',
): void => {
  const base = `/${portal}/orgs/{orgId}/terms`;
  const of = `the organization's **${kind}** terms`;

  registry.registerPath({
    method: 'get',
    path: base,
    tags,
    summary: `List ${of}`,
    description:
      `${WHAT_IT_IS}\n\n**Omit \`status\` and you get everything** — live and retired together, ` +
      'which is what a management section wants, and what a bare GET on a collection ought to ' +
      'mean. Pass `?status=active` or `?status=disabled` to narrow it.\n\n' +
      'A **picker** must ask for `?status=active` explicitly: an unfiltered list includes retired ' +
      'sets, and a retired set is exactly the one that must not be pickable.',
    security,
    request: { params: orgParam, query: z.object(statusQuery) },
    responses: { 200: jsonResponse('The sets', orgTermsListSchema), ...common },
  });

  registry.registerPath({
    method: 'post',
    path: base,
    tags,
    summary: `Add a set of ${of} (owner)`,
    description:
      'Owner-only. `content` is sanitised before it is stored; if nothing readable survives the ' +
      'request is a **422**, because a set that prints blank on a signed document is worse than ' +
      'no set at all.\n\nThe first set of a kind becomes the default whether or not `isDefault` ' +
      'is sent.',
    security,
    request: { params: orgParam, body: jsonBody(createOrgTermsSchema) },
    responses: {
      201: jsonResponse('The new set', orgTermsSchema),
      ...common,
      ...ownerOnly,
      ...badContent,
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${base}/{id}`,
    tags,
    summary: `Read one set of ${of}`,
    security,
    request: { params: orgIdParam },
    responses: { 200: jsonResponse('The set', orgTermsSchema), ...common, ...missing },
  });

  registry.registerPath({
    method: 'patch',
    path: `${base}/{id}`,
    tags,
    summary: `Edit, promote or retire a set of ${of} (owner)`,
    description:
      'Owner-only, and **one endpoint for three actions**:\n\n' +
      '- **edit** — send `title`, `content` or `effectiveDate`; any edit bumps `updatedAt`\n' +
      '- **promote** — `{ "isDefault": true }` makes this the set a form preselects and clears ' +
      'the previous default for this kind, in one transaction\n' +
      '- **retire** — `{ "status": "disabled" }`. Nothing is deleted: an agreement frozen ' +
      'against this set still reads, so it only leaves the picker. The same call with ' +
      '`"active"` brings it back. Retiring also clears `isDefault`\n\n' +
      'A retired set **cannot** be promoted: `{ "isDefault": true }` on its own is a 422, ' +
      'because it would strip the flag from the live default and leave the org with none. Send ' +
      '`{ "isDefault": true, "status": "active" }` to re-activate and promote in one call.\n\n' +
      '`kind` cannot be changed — a set written as purchase terms does not become sales terms.',
    security,
    request: { params: orgIdParam, body: jsonBody(updateOrgTermsSchema) },
    responses: {
      200: jsonResponse('The updated set', orgTermsSchema),
      ...common,
      ...ownerOnly,
      ...missing,
      ...badContent,
    },
  });
};

export const registerOrgTermsDocs = (registry: OpenAPIRegistry): void => {
  registerTree(registry, 'customer', 'purchase');
  registerTree(registry, 'vendor', 'sales');
};
