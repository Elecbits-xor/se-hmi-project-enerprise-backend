import { z } from '../../../shared/zod.js';
import {
  alternatePreferenceSchema,
  fileRefList,
  freeText,
  labelList,
} from './common.schema.js';

/**
 * Component Sourcing — what to buy for one board, and who buys it.
 *
 * PER BOARD: each PCB in the product has its own grade, its own quantities and its own
 * alternates policy, so this is filled once for every board in 1..boardsCount.
 *
 * The BOMs themselves are NOT here. One electronics BOM and one electro-mechanical BOM
 * cover the whole product however many boards it has, so they live on the project row
 * and are saved once at PATCH /projects/:projectId/boms — see boxbuild.schema.ts. What
 * remains below is the part that genuinely varies board to board.
 */

const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'] as const;

const COMPONENT_GRADES = [
  'CONSUMER',
  'AEROSPACE',
  'DEFENCE',
  'INDUSTRIAL',
  'AUTOMOTIVE',
  'MEDICAL',
  'OTHERS',
] as const;

/**
 * Everything the stage collects regardless of who is sourcing. The two branches below
 * differ only in how alternates are described — one BOM's worth, or two.
 */
const baseShape = {
  totalUnits: z.number().int().min(0),
  priority: z.enum(PRIORITIES),
  componentGrade: z.enum(COMPONENT_GRADES),
  // Only meaningful when the grade is OTHERS, but not modelled as a discriminated union:
  // `componentGrade` already discriminates the payload above at a coarser level, and Zod
  // permits one discriminator per union. The frontend simply omits it otherwise.
  componentGradeOther: freeText().optional(),
  certificationRequirement: labelList(),
  safetyStockPercentage: z.number().min(0),
  // A string, not a number: the field is a free-text budget box ("33", "under 5L", "").
  targetComponentBudget: z.string(),
  testingReportRequired: z.boolean(),
  /**
   * Both dropped from the UI, both still accepted. Old rows carry them and the reviewer
   * still reads them, so rejecting the two would make a saved section un-resaveable.
   */
  bomFormat: z.string().optional(),
  moistureSenstivityLevel: z.string().optional(),
} as const;

/** The alternates policy for one BOM: may we substitute, and who picks the substitute. */
const alternatesShape = {
  alternateAcceptance: z.boolean().optional(),
  alternateSuggestionPreference: alternatePreferenceSchema.optional(),
  // Named when the preference is BY_ELECBITS...
  preferredVendorName: freeText().optional(),
  // ...and uploaded when it is BY_CUSTOMER.
  alternateSuggestionBomFiles: fileRefList().optional(),
} as const;

/**
 * HYBRID splits the BOM in two — Elecbits buys some lines, the customer supplies the rest
 * — and each half carries its OWN alternates policy. That is why this is a discriminated
 * union rather than a `handledBy` flag beside a shared field set: under HYBRID the single
 * `alternateAcceptance` family is meaningless (which half would it describe?), and under
 * the other two the `*ForElecbitsBom` / `*ForCustomerBom` families are. A flag would let a
 * caller send both and leave the reviewer to guess.
 *
 * The split itself — which lines Elecbits buys and which the customer supplies — is drawn
 * once for the product, in the project-level BOM pair. What each arm decides here is the
 * alternates POLICY for this board against those halves, which is why a board may be
 * HYBRID while its neighbour is BY_ELECBITS.
 *
 * BY_ELECBITS and BY_CUSTOMER share an arm because they genuinely share a shape: there is
 * one undivided BOM either way, and only the payer differs. Splitting them would be two
 * identical arms kept in step by hand.
 */
export const componentProcurementSchema = z.discriminatedUnion('stageHandledBy', [
  z.strictObject({
    stageHandledBy: z.literal('BY_ELECBITS'),
    ...baseShape,
    ...alternatesShape,
  }),
  z.strictObject({
    stageHandledBy: z.literal('BY_CUSTOMER'),
    ...baseShape,
    ...alternatesShape,
  }),
  z.strictObject({
    stageHandledBy: z.literal('HYBRID'),
    ...baseShape,
    alternateAcceptanceForElecbitsBom: z.boolean().optional(),
    alternateSuggestionPreferenceForElecbitsBom: alternatePreferenceSchema.optional(),
    preferredVendorNameForElecbitsBom: freeText().optional(),
    alternateSuggestionBomFilesForElecbitsBom: fileRefList().optional(),
    alternateAcceptanceForCustomerBom: z.boolean().optional(),
    alternateSuggestionPreferenceForCustomerBom: alternatePreferenceSchema.optional(),
    preferredVendorNameForCustomerBom: freeText().optional(),
    alternateSuggestionBomFilesForCustomerBom: fileRefList().optional(),
  }),
]);

export type ComponentProcurementInput = z.infer<typeof componentProcurementSchema>;
