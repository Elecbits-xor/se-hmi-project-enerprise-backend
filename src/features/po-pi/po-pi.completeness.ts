import createError from 'http-errors';
import type { AddressRow, BillingProfileRow } from '../../db/schema/index.js';

/**
 * What a party has to have before it can be printed on a PO or a PI (note 52 §3, D6).
 *
 * Every field on `billing_profiles` and `addresses` is nullable, because both tables also serve
 * drafts, couriers and half-filled onboarding. That is right for the tables and wrong for a tax
 * document: without the check below a PO can be issued against a profile holding nothing but a
 * legal name, `place_of_supply` silently lands null, and the gap is found by whoever has to file
 * the return.
 *
 * **The check is at ISSUE, not on the profile or the address itself.** An address kept for a
 * courier does not need a GSTIN; the moment it is about to be printed on a tax document, it does.
 * Validating the row on save would make every org fill in fields for a purpose they may never put
 * it to.
 *
 * Agreements already issued are NOT revisited. This gates new issues only — rows frozen before
 * the rule existed keep whatever they froze, because rewriting them would change documents people
 * already hold.
 */

/** One missing field, named the way the API names it, so a client can point at its own form. */
type Missing = { field: string; label: string };

const missingOf = (
  checks: readonly (readonly [field: string, label: string, value: unknown])[],
): Missing[] =>
  checks
    .filter(([, , value]) => typeof value !== 'string' || value.trim().length === 0)
    .map(([field, label]) => ({ field, label }));

/**
 * Raise the 422 that names what is missing.
 *
 * 422 rather than 400: the request is well-formed and the id resolves — what fails is the state of
 * the thing it points at, which the caller fixes somewhere else entirely. A 400 would send a
 * developer looking at the request body.
 *
 * `details.missing` carries the fields, because "billing profile is incomplete" tells somebody to
 * go and look at a form with fifteen boxes on it.
 */
const incomplete = (
  message: string,
  code: string,
  subject: { id: string; label: string | null },
  missing: Missing[],
): never => {
  throw createError(422, message, {
    code,
    details: { id: subject.id, label: subject.label, missing },
  });
};

/**
 * The fields a PO/PI prints for a PARTY — buyer or seller, the rule is the same for both.
 *
 * `taxId` is in the list because a GST document without a GSTIN cannot be filed, and `stateCode`
 * because place of supply is derived from it. `taxIdType` is NOT: it is only meaningful beside a
 * number, and a blank one beside a present number is a formatting problem, not a missing party.
 * `line2` is optional in every address scheme there is.
 */
export const assertBillingProfileComplete = (
  profile: BillingProfileRow,
  { code, message }: { code: string; message: string },
): void => {
  const missing = missingOf([
    ['legalName', 'Legal name', profile.legalName],
    ['taxId', 'Tax id (GSTIN)', profile.taxId],
    ['line1', 'Address line 1', profile.line1],
    ['city', 'City', profile.city],
    ['state', 'State', profile.state],
    ['stateCode', 'State code', profile.stateCode],
    ['postalCode', 'Postal code', profile.postalCode],
  ]);

  if (missing.length > 0) {
    incomplete(message, code, { id: profile.id, label: profile.legalName }, missing);
  }
};

/**
 * The fields an address prints on the document — ship-to on the PO, ship-from on the PI.
 *
 * Narrower than a billing profile: an address carries no tax identity, and `line1` is already NOT
 * NULL in the table, so what is actually at risk is the three that decide where a consignment goes
 * and which state it crosses into. `stateCode` matters twice over — it is the e-way bill's
 * destination state, and on the buyer's side it is what `place_of_supply` is taken from.
 */
export const assertAddressComplete = (
  address: AddressRow,
  { code, message }: { code: string; message: string },
): void => {
  const missing = missingOf([
    ['line1', 'Address line 1', address.line1],
    ['city', 'City', address.city],
    ['state', 'State', address.state],
    ['stateCode', 'State code', address.stateCode],
    ['postalCode', 'Postal code', address.postalCode],
  ]);

  if (missing.length > 0) {
    incomplete(message, code, { id: address.id, label: address.label }, missing);
  }
};
