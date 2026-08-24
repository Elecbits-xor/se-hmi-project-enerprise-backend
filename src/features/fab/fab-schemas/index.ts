import { z } from '../../../shared/zod.js';
import { aluminumProjectSchema } from './aluminum.schema.js';
import { copperProjectSchema } from './copper.schema.js';
import { flexProjectSchema } from './flex.schema.js';
import { fr4ProjectSchema } from './fr4.schema.js';
import { rogersProjectSchema } from './rogers.schema.js';
import { teflonProjectSchema } from './teflon.schema.js';

/**
 * The create request: one arm per substrate, discriminated on `baseMaterial`.
 *
 * The discriminant sits at the TOP of the request rather than inside the board spec,
 * because it decides the shape of every section — which options each group offers, and
 * whether a group exists at all. Hoisting it means it appears exactly once in the
 * payload and no two groups can disagree about which material this is.
 *
 * Zod 4 keeps a `.superRefine()`d object a legal discriminated-union member (refinements
 * are stored on the schema rather than wrapping it), so each arm carries its own
 * physics — FR-4's dimension table, Aluminum's panel cap — instead of one big
 * `if (baseMaterial === …)` switch. On Zod 3 this wasn't possible; don't reintroduce the
 * switch if these are ever refactored.
 *
 * Adding a substrate: a new file exporting an arm, plus one entry here. `BASE_MATERIALS`
 * and the DTO's switch then fail to compile until they handle it too.
 */
export const createFabProjectSchema = z.discriminatedUnion('baseMaterial', [
  fr4ProjectSchema,
  aluminumProjectSchema,
  copperProjectSchema,
  flexProjectSchema,
  rogersProjectSchema,
  teflonProjectSchema,
]);

export type CreateFabProjectInput = z.infer<typeof createFabProjectSchema>;

export {
  aluminumProjectSchema,
  copperProjectSchema,
  flexProjectSchema,
  fr4ProjectSchema,
  rogersProjectSchema,
  teflonProjectSchema,
};
