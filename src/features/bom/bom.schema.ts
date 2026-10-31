import { BOM_TYPES, type BomType } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * BOM file response (the GET-parsed endpoint). `extractedBom` is the AI's
 * original parse; `updatedBom` is the user-edited version (null until edited).
 */
export const bomFileSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    filename: z.string(),
    filetype: z.string(),
    filelocation: z.string(),
    filekey: z.string(),
    // Short-lived presigned S3 GET URL for the original file, minted per request.
    presignedUrl: z.string().url(),
    extractedBom: z.unknown(),
    updatedBom: z.unknown(),
    // Original rows collapsed by the MPN-merge (only the MPNs that had duplicates),
    // so the UI can show what was merged. Null until the BOM is edited.
    mergedSourceRows: z.unknown(),
    createdAt: z.string().datetime(),
  })
  .openapi('BomFile');

/**
 * One saved BOM row — what `updated_bom` holds. Shared by the per-file save below and the BOM
 * edit (`PUT /sourcing/projects/:id/bom`), so a row means the same thing to both.
 */
export const bomRowSchema = z.object({
  /*
   * OPTIONAL at the shape level, because whether a row needs one depends on the BOM's kind — and
   * `bomRowIssues` owns that rule. Requiring the key here would force a consumables BOM to send
   * `mpn: ""` on every row, which is a meaningless value invented to satisfy a schema.
   */
  mpn: z.string().optional(),
  quantity: z.number().int().positive(),
  description: z.string().optional(),
  manufacturer: z.string().optional(),
  designator: z.string().optional(),
  comment: z.string().optional(),
  /*
   * The three fields a parse cannot supply, so the customer sets them on the BOM edit grid.
   *
   * `itemName` is WHAT the item is ("Resistor", "COUPLING") — distinct from `mpn` (which
   * exact one) and `description` (to what spec). The ids are catalogue references, picked from
   * dropdowns fed by `GET /uoms`: a sheet's own unit column says `PC`, `pcs`, `Nos` or `EA`,
   * and guessing which catalogue entry that is would reintroduce the wrong-unit bug this
   * exists to fix. An id is unambiguous and the column's FK proves it is real.
   *
   * All optional, and nothing defaults them: a customer who ignores the dropdowns gets nulls,
   * which for an electronic line conventionally reads as pieces.
   */
  itemName: z.string().trim().min(1).optional(),
  uomId: z.string().uuid().optional(),
  packagingId: z.string().uuid().optional(),
  /*
   * What the buyer REQUIRES of the part, set on the same grid as the three above.
   *
   * Conditions rather than descriptions, which is why they live on the line and not on the
   * agreement: a moisture-sensitive IC can want a tighter date code than the passives
   * beside it, a solder paste has a shelf life and a resistor does not, and a certificate
   * is demanded for the parts that matter rather than uniformly.
   *
   * Numbers, not the free text a sheet would carry — `≤ 24 Months` as a string cannot be
   * compared against anything. Receiving already records what each would be checked
   * against (`grn_lines.date_code`, `shelf_life_duration` / `_unit`, `manufacturing_date`,
   * `expiry_date`), so a stated integer can become a real gate at the bench later.
   *
   * All optional and none defaulted: absent means the buyer stated no condition, which is
   * a different answer from a condition of zero.
   */

  /** The oldest date code accepted, in months. Bounded at fifty years — far past anything
   *  real, but it keeps a mistyped cell out of the column. */
  dateCodeMaxAgeMonths: z.number().int().positive().max(600).optional(),

  /** How much of the part's OWN shelf life must remain on arrival. A percentage because it
   *  is relative to that item's life, not to a fixed window. */
  minShelfLifeRemainingPct: z.number().int().min(1).max(100).optional(),

  /** Whether a certificate of conformance must come with the goods. */
  cocRequired: z.boolean().optional(),
});

// A saved BOM with no rows would leave its project with no lines to source.
export const bomRowsSchema = z.array(bomRowSchema).min(1, 'A BOM needs at least one row');

export type BomRow = z.infer<typeof bomRowSchema>;

/**
 * Per-row identity, by the BOM's kind: what a row is missing, pathed to its index and field.
 *
 * These are the same two rules `isQuotableRow` applies when a project's lines are built — except
 * that there, a failing row is silently DROPPED. A BOM that quietly loses three rows between the
 * grid and the project is the worst version of this: no error, and the only symptom is a line
 * count that does not match the sheet. Refusing the save names the row instead, so a client can
 * highlight the cell rather than show a form-level message about a hundred-row BOM.
 *
 * A plain function rather than a refine, because the BOM edit knows the kind only once it has
 * read the project — after the body has been parsed.
 */
export const bomRowIssues = (
  rows: readonly BomRow[],
  bomType: BomType,
): { path: [number, 'mpn' | 'itemName']; message: string }[] => {
  // `other` is the odd one out, not `electrical`: an electronic part is looked up by MPN and a
  // mechanical one is ordered against a supplier material number, so both require it. Only a
  // consumable is identified by name alone.
  const identifiedByName = bomType === 'other';
  const issues: { path: [number, 'mpn' | 'itemName']; message: string }[] = [];

  rows.forEach((row, index) => {
    // Both are optional in the shape, so "absent" and "present but blank" are the same thing
    // here — a cell the user cleared and a key the client omitted mean equally little.
    if (identifiedByName) {
      if ((row.itemName?.trim() ?? '') === '') {
        issues.push({
          path: [index, 'itemName'],
          message: 'A consumables line needs an item name',
        });
      }
      return;
    }
    if ((row.mpn?.trim() ?? '') === '') {
      issues.push({
        path: [index, 'mpn'],
        message:
          bomType === 'electrical'
            ? 'An electrical BOM line needs a part number'
            : 'A mechanical BOM line needs a part number',
      });
    }
  });
  return issues;
};

/**
 * Body for saving a user-edited BOM into `updated_bom`. Individual line-item keys
 * aren't fixed here (the BOM mirrors the AI parse the client edited), so we only
 * require an array of objects — never a scalar, null, or bare object.
 *
 * `bomType` is a VALIDATION HINT, not stored. The controller reads only `updatedBom`, so nothing
 * persists it — see the refine below for what it buys and why it cannot be authoritative.
 */
export const updateBomSchema = z
  .object({
    /*
     * What kind of BOM this is. REQUIRED — a save without it is a 400.
     *
     * It decides what identifies a row, and there is no safe default: assuming `electrical` would
     * demand a part number from a consumables BOM that has none, and assuming `other` would accept
     * an electronic line that can never be priced. The caller always knows, because the user picks
     * the sourcing type before uploading.
     *
     * This is a breaking change for any client that is not sending it yet, and deliberately so: the
     * alternative was accepting a row here and silently DROPPING it at project creation, where the
     * only symptom is a line count that does not match the spreadsheet.
     *
     * NOT AUTHORITATIVE, and deliberately not persisted onto `bom_files`. The real `bom_type` lives
     * on the project (one place, one answer) and is set when the project is created — which can be
     * after this call, with a different value. So a file validated as `other` may still be attached
     * to an `electrical` project, where its part-number-less rows are dropped. `isQuotableRow` at
     * create time remains the gate; this is validate-early, enforce-late.
     */
    bomType: z.enum(BOM_TYPES),
    updatedBom: bomRowsSchema,
  })
  // Per-row identity, checked HERE so the user can fix it — see `bomRowIssues`.
  .superRefine((value, ctx) => {
    for (const issue of bomRowIssues(value.updatedBom, value.bomType)) {
      ctx.addIssue({
        code: 'custom',
        path: ['updatedBom', ...issue.path],
        message: issue.message,
      });
    }
  });

export type UpdateBomInput = z.infer<typeof updateBomSchema>;
