import { z } from '../../shared/zod.js';
import {
  projectCustomerSchema,
  withProjectOrigin,
} from '../projects/project-parties.schema.js';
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

// --- Response ---------------------------------------------------------------

/**
 * Fields the server owns, added to every arm. The quote is NOT bundled here — it's fetched
 * through its own quote endpoint, so the project read stays a pure project.
 *
 * Every key here must be one the arms DON'T already have: Zod 4 refuses to `.extend()` a
 * schema carrying refinements when the extension would overwrite an existing key, and
 * every arm is refined. That is why `description` is declared nullable at its source in
 * common.schema.ts rather than being restated here, and why `gerberFileIds` is not repeated.
 */
/** One gerber archive on a project, as a screen lists it. Mirrors sourcing's BOM file shape. */
export const projectGerberFileSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string(),
    filesize: z.number().int(), // bytes
  })
  .openapi('ProjectGerberFile');

const persistedFields = {
  id: z.string().uuid(),
  // Who owns the project and who there created it — see ProjectCustomer.
  customer: projectCustomerSchema,
  /*
   * The gerber archives attached to this project, oldest first — each with its name and size,
   * so the Summary can list them without a read of its own. A gerber file's `id` is also its
   * document id, so it downloads through the documents route of whichever tree reads it.
   *
   * `gerberFileIds` stays beside it: that is what create takes, and both are derived from one
   * query so they cannot disagree.
   */
  gerberFiles: z.array(projectGerberFileSchema),
  /*
   * The org selection the customer has ACCEPTED on this project, or null.
   *
   * On the project rather than only on the quote sheet because a screen needs the FACT far more
   * often than it needs the quotes: a fabrication project accepts one offer for the whole
   * project, so an acceptance standing is also "this RFQ is closed" — which the header's Send
   * RFQ reads on every tab. Without it the page pulled every vendor's full quote, on every tab,
   * to derive one boolean.
   *
   * The id and not a flag, so the caller can tell WHICH selection it is without a second read.
   */
  acceptedSelectionId: z.string().uuid().nullable(),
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

// The project as its owner reads it on the customer tree: plus where it was copied from.
export const ownFabProjectSchema =
  withProjectOrigin(fabProjectSchema).openapi('OwnFabProject');
