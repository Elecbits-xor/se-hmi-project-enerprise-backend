import { z } from '../../../shared/zod.js';

/**
 * Numeric option sets shared by the material schemas — layer counts, board thicknesses,
 * copper weights, castellated edge counts.
 *
 * Zod has `z.enum` for strings only, so numeric sets need `z.literal([...])`. Two
 * details make this worth a helper rather than inlining it:
 *
 *  - **The OpenAPI override is not optional.** `zod-to-openapi` 8.5 renders a
 *    multi-value `z.literal([1, 2, 4, 6])` as `enum: [1]` — only the first value. The
 *    docs would then advertise a single legal layer count while the API accepted four,
 *    which is worse than no docs. The explicit `.openapi()` metadata corrects it.
 *  - The alternative, `z.union([z.literal(1), ...])`, documents correctly but degrades
 *    the error to a bare "Invalid input". `z.literal([...])` says
 *    "expected one of 1|2|4|6", which is what a client integrating the form needs.
 *
 * Accepts the `as const` arrays from fab.constants.ts directly, so the validator and
 * the documented option list are the same source.
 */
export const numberEnum = <const T extends readonly [number, ...number[]]>(values: T) =>
  z.literal(values).openapi({ type: 'number', enum: [...values] });
