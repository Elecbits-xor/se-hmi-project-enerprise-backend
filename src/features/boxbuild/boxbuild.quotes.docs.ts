import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { errorResponse, jsonBody, jsonResponse } from '../../docs/helpers.js';
import { BOX_BUILD_LINE_KINDS } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  boxbuildCustomerQuoteListSchema,
  boxbuildQuoteListSchema,
  boxbuildQuoteOfferSchema,
  createBoxBuildQuoteOfferSchema,
  saveBoxBuildQuoteLineSchema,
  setBoxBuildAcceptedQuoteSchema,
  setBoxBuildForwardedOfferSchema,
  updateBoxBuildQuoteOfferSchema,
} from './boxbuild.quotes.schema.js';

const VENDOR_BASE = '/vendor/orgs/{orgId}/boxbuild';
const CUSTOMER_BASE = '/customer/orgs/{orgId}/boxbuild';

const vendorProjectParams = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
});

/**
 * Swagger for box build quotes — the vendor's quoting endpoints and the customer's compare and
 * accept. Kept apart from boxbuild.docs.ts, which documents the customer's requirement-gathering
 * routes, so quoting and requirement gathering can change independently.
 */
export const registerBoxBuildQuotesDocs = (registry: OpenAPIRegistry): void => {
  registry.registerPath({
    method: 'get',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes`,
    tags: ['Box Build'],
    summary:
      "List the vendor org's box build offers with their saved categories and the forwarded pick",
    description:
      "Every offer the vendor org has on the project (its team members' and the owner's), each " +
      'with the categories saved so far in sheet order and `missingLineKinds` — an offer can be ' +
      'forwarded only once that list is empty. Money is a 2dp decimal string. Only the ' +
      "caller's own org's offers are returned.",
    security: [{ bearerAuth: [] }],
    request: { params: vendorProjectParams },
    responses: {
      200: jsonResponse(
        "The org's offers with lines and missing categories, plus forwardedOfferId",
        boxbuildQuoteListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared with this vendor, or not a box build project',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes`,
    tags: ['Box Build'],
    summary: "Create the caller's box build offer header (vendor)",
    description:
      "Creates the calling member's offer on a customer's box build: currency, one tax rate for " +
      'the whole sheet, and an optional note. No categories yet — they are saved one at a time ' +
      'afterwards — so every total starts at "0.00" and all eight categories are in ' +
      '`missingLineKinds`. `totalUnits` and `boardsCount` are copied from the project. One offer ' +
      'per member, and only once the customer has submitted the requirements. ' +
      'A box build vendor must have APPROVED every requirement section before it may quote: the call is refused (409, REQUIREMENTS_NOT_APPROVED) while any section is unreviewed, sent back, rejected, or approved against a spec version the customer has since moved past. `details.unapproved` names each one with its section, boardIndex and current status.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams,
      body: jsonBody(createBoxBuildQuoteOfferSchema),
    },
    responses: {
      201: jsonResponse(
        'The created offer — no lines yet, all eight categories missing',
        boxbuildQuoteOfferSchema,
      ),
      400: errorResponse('Invalid project id, or the body failed validation'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared with this vendor, or not a box build project',
      ),
      409: errorResponse(
        'Requirements not submitted yet (BOXBUILD_REQUIREMENTS_NOT_SUBMITTED), the caller already has an offer on this project (BOXBUILD_QUOTE_EXISTS), or this vendor has not approved every requirement section (REQUIREMENTS_NOT_APPROVED, with details.unapproved)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes/selection`,
    tags: ['Box Build'],
    summary:
      "Forward one of the org's box build offers to the customer, or withdraw it (vendor, owner)",
    description:
      "`offerId` forwards that offer — or switches the org's forward to it; `null` withdraws. " +
      'Only a complete offer can be forwarded: all eight categories saved (one saved at "0.00" ' +
      "counts), otherwise 400 with `details.missing`. Forwarding sets the org's RFQ status to " +
      '`submitted` and locks the offer against edits; withdrawing sets it back to `pending` and ' +
      'unlocks it. Once the customer has accepted the forward it can be neither switched nor ' +
      'withdrawn. Forwarding is refused until the org has APPROVED every requirement section ' +
      '(409, REQUIREMENTS_NOT_APPROVED, with details.unapproved) — including a section it approved ' +
      'earlier whose spec the customer has since changed for it, which counts as unapproved until ' +
      'it is reviewed again. WITHDRAWING is never gated on approval: it takes a quote off the ' +
      'table, which is the outcome that rule wants. A forward is also withdrawn for the org, ' +
      'without this call, when the customer answers one of its change requests: that quote was ' +
      "priced against the old spec. Returns the org's quote list, as GET does.",
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams,
      body: jsonBody(setBoxBuildForwardedOfferSchema),
    },
    responses: {
      200: jsonResponse(
        "The org's offers and its forwarded pick after the change",
        boxbuildQuoteListSchema,
      ),
      400: errorResponse(
        'Invalid project id, the body failed validation, or the offer has categories not priced yet (BOXBUILD_QUOTE_INCOMPLETE, with details.missing)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not an owner of this vendor org, or the project is no longer shared with it (RFQ_ACCESS_REVOKED)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, or offer not found on this project for this org (BOXBUILD_QUOTE_NOT_FOUND)',
      ),
      409: errorResponse(
        "The customer has accepted the org's forward (BOXBUILD_QUOTE_ACCEPTED_LOCKED), or the org " +
          'has not approved every requirement section (REQUIREMENTS_NOT_APPROVED, with ' +
          'details.unapproved) — on a forward only; a withdraw is not gated',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes/{offerId}`,
    tags: ['Box Build'],
    summary: 'Edit a box build offer header (vendor, author or org owner)',
    description:
      'Changes the offer header — `currency`, `taxRateBps`, `note`. Only the fields sent change; ' +
      'at least one is required, and `note: null` clears the note. The tax and total are ' +
      're-derived from the categories already saved, so a new tax rate reprices the sheet. ' +
      'Returns the whole updated offer. Only the offer author or an org owner may edit; a ' +
      'forwarded or accepted offer cannot be edited.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams.extend({ offerId: z.string().uuid() }),
      body: jsonBody(updateBoxBuildQuoteOfferSchema),
    },
    responses: {
      200: jsonResponse(
        'The updated offer, with every saved line and the re-derived totals',
        boxbuildQuoteOfferSchema,
      ),
      400: errorResponse(
        'Invalid id, the body failed validation or was empty, or the total is too large for a quote (BOXBUILD_QUOTE_AMOUNT_TOO_LARGE)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, the project is no longer shared with it (RFQ_ACCESS_REVOKED), or the caller is neither the author nor an org owner (BOXBUILD_QUOTE_NOT_AUTHOR)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, or offer not found on this project for this org (BOXBUILD_QUOTE_NOT_FOUND)',
      ),
      409: errorResponse(
        'The offer is forwarded to the customer (BOXBUILD_QUOTE_FORWARDED) or accepted (BOXBUILD_QUOTE_ACCEPTED_LOCKED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${VENDOR_BASE}/projects/{projectId}/quotes/{offerId}/lines/{lineKind}`,
    tags: ['Box Build'],
    summary: 'Save one category of a box build offer (vendor, author or org owner)',
    description:
      'Creates or replaces one category of the offer. Margin and tax code are PER SUB-LINE, ' +
      'not per category. For each sub-line the server resolves `uomId` / `packagingId` against ' +
      'the global catalogues and freezes the snapshots, then derives ' +
      '`landedUnitCost` (= `sourcedUnitCost`; box build applies no MCMA uplifts) and ' +
      '`quotedUnitPrice` = landed × (1 + marginBps/10000), rounded half-up ONCE, on the unit. ' +
      'The category then derives `totalSourcedCost` = Σ quantity × sourcedUnitCost, ' +
      '`totalLandedCost` = Σ quantity × landedUnitCost, ' +
      '`totalQuotedAmount` = Σ quantity × quotedUnitPrice, and `totalMargin` as the residual, ' +
      'so totalQuotedAmount = totalLandedCost + totalMargin exactly. Only `totalQuotedAmount` ' +
      'reaches the customer. The offer subtotal, tax and total are re-derived from ' +
      'every saved line. Returns the whole updated offer. Only the offer author or an org owner ' +
      'may save; a forwarded or accepted offer cannot be edited. A retired or unknown UOM or ' +
      'packaging is a 400.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams.extend({
        offerId: z.string().uuid(),
        lineKind: z.enum(BOX_BUILD_LINE_KINDS).openapi({
          description: 'The category being saved. Any other value is a 404.',
        }),
      }),
      body: jsonBody(saveBoxBuildQuoteLineSchema),
    },
    responses: {
      200: jsonResponse(
        'The updated offer, with every saved line and the new totals',
        boxbuildQuoteOfferSchema,
      ),
      400: errorResponse(
        'Invalid id, the body failed validation, or an amount is too large for a quote (BOXBUILD_QUOTE_AMOUNT_TOO_LARGE)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse(
        'Not a vendor member of this org, the project is no longer shared with it (RFQ_ACCESS_REVOKED), or the caller is neither the author nor an org owner (BOXBUILD_QUOTE_NOT_AUTHOR)',
      ),
      404: errorResponse(
        'Project not shared or not a box build, offer not found on this project for this org (BOXBUILD_QUOTE_NOT_FOUND), or unknown line kind',
      ),
      409: errorResponse(
        'The offer is forwarded to the customer (BOXBUILD_QUOTE_FORWARDED) or accepted (BOXBUILD_QUOTE_ACCEPTED_LOCKED)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: `${CUSTOMER_BASE}/projects/{projectId}/quotes`,
    tags: ['Box Build'],
    summary: "List each vendor org's forwarded box build quote (customer compare list)",
    description:
      'One entry per vendor org that has forwarded a quote, cheapest total first: the quoting org, ' +
      'the sheet totals and all eight categories, and `selectionId` — what the accept call takes. ' +
      'A vendor that has withdrawn is not listed. `acceptedSelectionId` is the forward the ' +
      'customer has accepted, or null. Any member of the customer org may read it. ' +
      '`clientTerms` is set when the vendor priced the offer from its costing sheets: per SKU ' +
      'the volume, unit price, the eight category prices, contract value and NRE (2dp strings ' +
      "in the offer's currency, adding up exactly to the offer lines and subtotal), plus " +
      'validity, payment / delivery / lead time, assumptions and open items. It never carries a ' +
      'cost, overhead or margin. Null when the offer was priced by hand.',
    security: [{ bearerAuth: [] }],
    request: { params: vendorProjectParams },
    responses: {
      200: jsonResponse(
        'Forwarded quotes and acceptedSelectionId',
        boxbuildCustomerQuoteListSchema,
      ),
      400: errorResponse('Invalid project id'),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not a member of this organization'),
      404: errorResponse('Box build project not found for this organization'),
      default: errorResponse('Unexpected error'),
    },
  });

  registry.registerPath({
    method: 'put',
    path: `${CUSTOMER_BASE}/projects/{projectId}/quotes/selection`,
    tags: ['Box Build'],
    summary:
      'Accept one forwarded box build quote, or clear the choice (customer, owner)',
    description:
      "`selectionId` (from the compare list) accepts that vendor org's forwarded quote, moving the " +
      'accept to it if another was accepted; `null` clears. Once accepted, the vendor can neither ' +
      'edit, switch nor withdraw that quote. The vendor RFQ status is not changed — it becomes ' +
      '`accepted` only when the PO/PI handshake completes. Locked while a PO/PI is in progress. ' +
      "The spec of record is the accepted vendor's own: its copy of any section the customer " +
      'changed for it, the original everywhere else. Returns the compare list, as GET does.',
    security: [{ bearerAuth: [] }],
    request: {
      params: vendorProjectParams,
      body: jsonBody(setBoxBuildAcceptedQuoteSchema),
    },
    responses: {
      200: jsonResponse(
        'The compare list after the change',
        boxbuildCustomerQuoteListSchema,
      ),
      400: errorResponse(
        'Invalid project id, the body failed validation, or that vendor has withdrawn its quote (BOXBUILD_SELECTION_EMPTY)',
      ),
      401: errorResponse('Missing, invalid, or expired token'),
      403: errorResponse('Not an owner of this organization'),
      404: errorResponse(
        'Box build project not found for this organization, or no such quote on it (BOXBUILD_SELECTION_NOT_FOUND)',
      ),
      409: errorResponse(
        'A PO/PI is in progress for this project; the accepted quote is locked (PO_PI_ACTIVE). Or ' +
          'production has started (BOXBUILD_IN_PRODUCTION)',
      ),
      default: errorResponse('Unexpected error'),
    },
  });
};
