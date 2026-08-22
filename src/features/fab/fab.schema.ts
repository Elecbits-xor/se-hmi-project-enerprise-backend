import {
  FAB_QUOTE_SOURCES,
  FAB_QUOTE_STATUSES,
} from '../../shared/constants/fab.constants.js';
import { z } from '../../shared/zod.js';
import { aluminumProjectSchema } from './fab-schemas/aluminum.schema.js';
import { copperProjectSchema } from './fab-schemas/copper.schema.js';
import { flexProjectSchema } from './fab-schemas/flex.schema.js';
import { fr4ProjectSchema } from './fab-schemas/fr4.schema.js';
import { rogersProjectSchema } from './fab-schemas/rogers.schema.js';
import { teflonProjectSchema } from './fab-schemas/teflon.schema.js';

/**
 * Request and response schemas for fabrication projects.
 *
 * The request is assembled in fab-schemas/index.ts (one arm per substrate); this file adds
 * the server-owned half and builds the response union from the SAME arms, so a group
 * cannot drift between what we accept and what we return.
 */

export { createFabProjectSchema } from './fab-schemas/index.js';
export type { CreateFabProjectInput } from './fab-schemas/index.js';

// --- Quote ------------------------------------------------------------------

/**
 * One source's answer, as the customer sees it. The vendor's raw payload is deliberately
 * absent: it is vendor-internal, may carry cost structure we don't expose, and nothing on
 * the customer side reads it. `reason` is the failure code when there is no price.
 */
export const fabVendorQuoteSchema = z
  .object({
    id: z.string().uuid(),
    source: z.enum(FAB_QUOTE_SOURCES),
    // Set only when an organization in this system priced it, not an API provider.
    quotedByOrgId: z.string().uuid().nullable(),
    totalPrice: z.number().nullable(),
    currency: z.string().nullable(),
    leadTimeDays: z.number().int().nullable(),
    reason: z.string().nullable(),
    respondedAt: z.string().datetime().nullable(),
    // How long this source's price holds. Null when there is no price to qualify.
    validUntil: z.string().datetime().nullable(),
  })
  .openapi('FabVendorQuote');

/**
 * A quote run: which sources were asked, how it turned out, and which answer is being
 * shown. It carries no money of its own — the platform adds no markup, fee or tax, so the
 * customer's price IS the chosen vendor's price. Read it from the entry in `vendorQuotes`
 * that `selectedVendorQuoteId` points at.
 *
 * Currency and validity live there too: a run can hold several sources quoting different
 * currencies and holding for different windows, which one pair on the run could only
 * misrepresent.
 *
 * `status` is computed from `vendorQuotes` on read, not stored — see the note on the
 * `fab_quotes` table. It is here because it is genuinely useful to a client, not because
 * anything persists it.
 */
export const fabQuoteSchema = z
  .object({
    id: z.string().uuid(),
    status: z.enum(FAB_QUOTE_STATUSES),
    selectedVendorQuoteId: z.string().uuid().nullable(),
    vendorQuotes: z.array(fabVendorQuoteSchema),
    createdAt: z.string().datetime(),
  })
  .openapi('FabQuote');

// --- Response ---------------------------------------------------------------

/**
 * Fields the server owns, added to every arm. `quote` is nullable because a project can
 * outlive its quote run: if the vendor call failed there is still a quote row (with a
 * failure reason), but a project restored from a partial write, or one whose quote was
 * never attempted, has none.
 *
 * Every key here must be one the arms DON'T already have: Zod 4 refuses to `.extend()` a
 * schema carrying refinements when the extension would overwrite an existing key, and
 * every arm is refined. That is why `description` is declared nullable at its source in
 * common.schema.ts rather than being restated here, and why `gerberFileIds` is not repeated.
 */
const persistedFields = {
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  createdByMembershipId: z.string().uuid().nullable(),
  quote: fabQuoteSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

/**
 * A persisted fabrication project — the same six arms as the request, extended with the
 * server-owned fields. Built from the request arms rather than re-declaring the groups,
 * so the documented response is provably the shape that was accepted.
 */
export const fabProjectSchema = z
  .discriminatedUnion('baseMaterial', [
    fr4ProjectSchema.extend(persistedFields).openapi('Fr4FabProject'),
    aluminumProjectSchema.extend(persistedFields).openapi('AluminumFabProject'),
    copperProjectSchema.extend(persistedFields).openapi('CopperFabProject'),
    flexProjectSchema.extend(persistedFields).openapi('FlexFabProject'),
    rogersProjectSchema.extend(persistedFields).openapi('RogersFabProject'),
    teflonProjectSchema.extend(persistedFields).openapi('TeflonFabProject'),
  ])
  .openapi('FabProject');
