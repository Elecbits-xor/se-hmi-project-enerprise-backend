import { MAX_BOX_BUILD_BOARDS } from '../../../shared/constants/constants.js';
import { z } from '../../../shared/zod.js';
import {
  alternatePreferenceSchema,
  fileRefList,
  freeText,
  labelList,
} from './common.schema.js';

/**
 * Component Sourcing — what to buy for the product, and who buys it.
 *
 * PROJECT-SCOPED: one form covers every board in 1..boardsCount. Grade, priority, safety
 * stock and the alternates policy are product decisions, not per-PCB ones, so repeating
 * the same answers `boardsCount` times was asking the same question that many times.
 *
 * The BOMs live HERE, as `bomSets`: each set is one electronics BOM plus one
 * electro-mechanical BOM (and, under HYBRID, the customer-supplied half of the
 * electronics BOM). One set is enough when every board shares the same files; the
 * customer adds another set when a board has its own. Bounded at `MAX_BOX_BUILD_BOARDS`
 * — there is never a reason to attach more pairs than there are boards.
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
 * One electronics + electro-mechanical pair, optionally with the HYBRID customer half.
 *
 * Empty lists are valid: a dropzone the customer left blank is a real answer, not a
 * missing field, and turning an empty pair into a 400 would make a BOM upload a new
 * precondition for submitting the section.
 */
export const bomSetSchema = z.strictObject({
  electronicBomFiles: fileRefList(),
  electroMechanicalBomFile: fileRefList(),
  customerElectronicBomFiles: fileRefList(),
});

export const bomSetsSchema = z.array(bomSetSchema).max(MAX_BOX_BUILD_BOARDS).default([]);

export type BomSet = z.infer<typeof bomSetSchema>;

/**
 * Everything the stage collects regardless of who is sourcing. The two branches below
 * differ only in how alternates are described — one BOM's worth, or two.
 */
const baseShape = {
  bomSets: bomSetsSchema,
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
