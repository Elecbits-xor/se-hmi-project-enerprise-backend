import {
  BOX_BUILD_HANDLED_BY,
  BOX_BUILD_INDUSTRIES,
  BOX_BUILD_PAYMENT_TERMS,
  BOX_BUILD_PHASES,
  BOX_BUILD_PRODUCTION_STAGES,
  BOX_BUILD_SECTION_STATUSES,
  BOX_BUILD_TARGET_COST_CURRENCIES,
  DEFAULT_BOX_BUILD_PAYMENT_TERM,
  MAX_BOX_BUILD_BOARDS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  BOXBUILD_SECTIONS,
  componentProcurementSchema,
  enclosureSchema,
  fileRefList,
  fileRefSchema,
  firmwareSchema,
  packagingAndLogisticsSchema,
  pcbAssemblySchema,
  pcbFabricationSchema,
  productAssemblySchema,
  testingAndValidationSchema,
} from './boxbuild-sections/index.js';

const targetCostSchema = z.object({
  amount: z.number().positive(),
  currency: z.enum(BOX_BUILD_TARGET_COST_CURRENCIES),
});

const productionSchema = z.discriminatedUnion('stage', [
  z.object({
    stage: z.literal(BOX_BUILD_PRODUCTION_STAGES[0]),
    targetCost: targetCostSchema,
    annualVolume: z.number().int().min(0),
  }),
  z.object({
    stage: z.literal(BOX_BUILD_PRODUCTION_STAGES[1]),
    targetCost: targetCostSchema.optional(),
    annualVolume: z.number().int().min(0),
  }),
]);

export const createBoxBuildProjectSchema = z.object({
  projectName: z.string().trim().min(1).max(200),
  boardsCount: z
    .number()
    .int()
    .positive()
    .max(MAX_BOX_BUILD_BOARDS, `Boards count cannot exceed ${MAX_BOX_BUILD_BOARDS}`),
  totalUnits: z.number().int().positive().min(1, 'Total units must be at least 1'),
  description: z.string().trim().optional(),
  industry: z.enum(BOX_BUILD_INDUSTRIES),
  production: productionSchema,
  // The default lives here, not on the column: the boundary is what every write
  // passes through, so a fresh database and an old one cannot disagree about it.
  preferredPaymentTerms: z
    .literal(BOX_BUILD_PAYMENT_TERMS)
    .default(DEFAULT_BOX_BUILD_PAYMENT_TERM),
  estimatedTimeline: z.string().trim().min(1),
  referenceLinks: z.string().url().optional(),
  contactPerson: z.string().trim().optional(),
  phone: z
    .string()
    .regex(/^\+?[1-9]\d{9,14}$/, {
      message: 'Invalid phone number',
    })
    .optional(),
  email: z.string().email('Invalid email address').optional(),
  ndaRequired: z.boolean().default(false),
});

export type CreateBoxBuildProjectInput = z.infer<typeof createBoxBuildProjectSchema>;

/**
 * Which boards carry firmware. A SET, replaced wholesale rather than patched: the
 * multi-select the customer is looking at has no notion of adding one board, and a PATCH
 * shape would have to invent one.
 *
 * Deduped and sorted by the schema itself, so nothing downstream — the required-section
 * arithmetic, the deleted-rows diff, the stored column — ever has to cope with `[3, 1, 3]`.
 * Bounded here at the hard ceiling only; the real bound is `<= project.boardsCount`, which
 * needs the project and so belongs to the service.
 */
export const firmwareBoardSelectionSchema = z.object({
  boardIndexes: z
    .array(z.number().int().min(1).max(MAX_BOX_BUILD_BOARDS))
    .max(MAX_BOX_BUILD_BOARDS)
    .transform((indexes) => [...new Set(indexes)].sort((a, b) => a - b)),
});

export type FirmwareBoardSelectionInput = z.infer<typeof firmwareBoardSelectionSchema>;

/**
 * The product's BOMs. Filled ONCE for the whole project, not once per board: a box with
 * four PCBs still has one electronics BOM and one electro-mechanical BOM, so these sit on
 * the project row rather than inside each board's `componentProcurement` payload.
 *
 * `customerElectronicBomFiles` is the half of the electronics BOM the customer supplies
 * under HYBRID sourcing, and belongs here rather than with the per-board alternates
 * policy because it is a half of THIS document — the split is drawn once for the product.
 *
 * Every field defaults to `[]`, which makes the write a replace and not a merge: sending
 * only `electronicBomFiles` clears the other two. That is the same contract the section
 * saves keep, and the alternative — merging — would leave a dropzone the customer just
 * emptied still holding its old files.
 */
export const boxbuildBomsSchema = z.object({
  electronicBomFiles: fileRefList(),
  electroMechanicalBomFile: fileRefList(),
  customerElectronicBomFiles: fileRefList(),
});

export type BoxBuildBomsInput = z.infer<typeof boxbuildBomsSchema>;

/**
 * Final submission. `ndaRequired` is answered here rather than at project creation
 * because it is the checkbox beside the submit button — the customer decides it having
 * seen everything they just described.
 */
export const submitRequirementsSchema = z.object({
  ndaRequired: z.boolean(),
});

export type SubmitRequirementsInput = z.infer<typeof submitRequirementsSchema>;

export const boxbuildProjectSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    createdByMembershipId: z.string().uuid().nullable(),
    projectName: z.string(),
    boardsCount: z.number().int(),
    totalUnits: z.number().int(),
    description: z.string().nullable(),
    industry: z.string(),
    production: productionSchema,
    preferredPaymentTerms: z.number(),
    estimatedTimeline: z.string().nullable(),
    referenceLinks: z.string().nullable(),
    contactPerson: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    ndaRequired: z.boolean(),
    phase: z.enum(BOX_BUILD_PHASES),
    requirementsSubmittedAt: z.string().datetime().nullable(),
    firmwareBoardIndexes: z.array(z.number().int()),
    electronicBomFiles: z.array(fileRefSchema),
    electroMechanicalBomFile: z.array(fileRefSchema),
    customerElectronicBomFiles: z.array(fileRefSchema),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildProject');

export type BoxBuildProject = z.infer<typeof boxbuildProjectSchema>;

/**
 * One saved section. `boardIndex` is null exactly when the section is project-scoped, so
 * a client can tell the two apart without consulting a list of which is which.
 *
 * `data` is left open: it is one of eight different validated shapes, and pinning it to a
 * union here would put all eight into every response's component. Each section's schema
 * is the contract for its own payload.
 */
export const boxbuildSectionSchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    section: z.enum(BOXBUILD_SECTIONS),
    boardIndex: z.number().int().nullable(),
    handledBy: z.enum(BOX_BUILD_HANDLED_BY),
    status: z.enum(BOX_BUILD_SECTION_STATUSES),
    version: z.number().int(),
    data: z.unknown(),
    updatedByMembershipId: z.string().uuid().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildSection');

export type BoxBuildSection = z.infer<typeof boxbuildSectionSchema>;

/** A section the project still owes, addressed the way a save would address it. */
export const boxbuildMissingSectionSchema = z
  .object({
    section: z.enum(BOXBUILD_SECTIONS),
    boardIndex: z.number().int().nullable(),
  })
  .openapi('BoxBuildMissingSection');

/**
 * How much of the form is done. Computed server-side, not by the client: the totals
 * depend on `boardsCount` and on the firmware selection, both of which are server state,
 * and the single-board frontend's client-side "n/8" counter has no way to see either.
 *
 * `missing` is the point of it — it is what makes a 400 from submit predictable, since the
 * customer can see exactly the same list before pressing the button.
 */
export const boxbuildProgressSchema = z
  .object({
    boardsCount: z.number().int(),
    firmwareBoardIndexes: z.array(z.number().int()),
    required: z.number().int(),
    completed: z.number().int(),
    missing: z.array(boxbuildMissingSectionSchema),
  })
  .openapi('BoxBuildProgress');

export const boxbuildSectionListSchema = z
  .object({
    sections: z.array(boxbuildSectionSchema),
    progress: boxbuildProgressSchema,
  })
  .openapi('BoxBuildSectionList');

export type BoxBuildSectionList = z.infer<typeof boxbuildSectionListSchema>;

/**
 * The result of replacing the firmware selection. `deletedBoardIndexes` names the boards
 * whose firmware section was removed because they were deselected — returned so the UI
 * can tell the customer what their click just threw away, rather than discovering it on
 * the next refetch.
 */
export const boxbuildFirmwareBoardsSchema = z
  .object({
    projectId: z.string().uuid(),
    boardsCount: z.number().int(),
    firmwareBoardIndexes: z.array(z.number().int()),
    deletedBoardIndexes: z.array(z.number().int()),
  })
  .openapi('BoxBuildFirmwareBoards');

export type BoxBuildFirmwareBoards = z.infer<typeof boxbuildFirmwareBoardsSchema>;

/**
 * One row of the firmware board picker: a board, whether it is currently opted in, and
 * the Gerber it was fabricated from.
 *
 * The Gerber is the point of it. "Board 1, Board 2, Board 3, Board 4" is unanswerable —
 * the customer described those boards one screen earlier and has no way to tell them
 * apart by index — so each choice carries the file they uploaded for it on the
 * pcbFabrication form, and the UI labels the checkbox with its `filename`.
 *
 * `gerberFiles` is empty when that board has no Gerber yet, which is NOT a reason to
 * hide the board: firmware may be chosen before fabrication is filled in, and the two
 * forms are independent. `pcbFabricationSaved` separates "fab form untouched" from "fab
 * form filled, no Gerber attached", which look identical from an empty list alone.
 */
export const boxbuildFirmwareBoardChoiceSchema = z
  .object({
    boardIndex: z.number().int(),
    selected: z.boolean(),
    pcbFabricationSaved: z.boolean(),
    gerberFiles: z.array(fileRefSchema),
  })
  .openapi('BoxBuildFirmwareBoardChoice');

/**
 * The whole picker: every board 1..boardsCount, whatever has been filled in so far.
 *
 * Built from `boardsCount` rather than from the saved fabrication rows, so a board whose
 * fab form is untouched still appears — the alternative would silently make firmware
 * unselectable for it, with nothing on screen to explain why.
 */
export const boxbuildFirmwareBoardChoicesSchema = z
  .object({
    projectId: z.string().uuid(),
    boardsCount: z.number().int(),
    firmwareBoardIndexes: z.array(z.number().int()),
    boards: z.array(boxbuildFirmwareBoardChoiceSchema),
  })
  .openapi('BoxBuildFirmwareBoardChoices');

export type BoxBuildFirmwareBoardChoices = z.infer<
  typeof boxbuildFirmwareBoardChoicesSchema
>;

/**
 * What the BOM save returns: the stored lists, echoed back so the UI renders the refs the
 * server actually kept rather than the ones it hoped it sent. Narrower than the whole
 * project because nothing else about the project moved.
 */
export const boxbuildProjectBomsSchema = z
  .object({
    projectId: z.string().uuid(),
    electronicBomFiles: z.array(fileRefSchema),
    electroMechanicalBomFile: z.array(fileRefSchema),
    customerElectronicBomFiles: z.array(fileRefSchema),
  })
  .openapi('BoxBuildProjectBoms');

export type BoxBuildProjectBoms = z.infer<typeof boxbuildProjectBomsSchema>;

/**
 * The body of a section save, for the docs: one of the eight payloads, chosen by the
 * `:section` path parameter. A union rather than a hand-written "object, shape varies" —
 * every arm is the exact schema the save path validates against, so Swagger shows the
 * real field list for each section and cannot drift from what the endpoint accepts.
 *
 * The runtime parse does NOT go through this union: it resolves one schema by key, so a
 * bad `pcbAssembly` body reports what is wrong with pcbAssembly instead of eight sets of
 * union errors.
 */
export const boxbuildSectionPayloadSchema = z
  .union([
    componentProcurementSchema,
    pcbFabricationSchema,
    pcbAssemblySchema,
    firmwareSchema,
    enclosureSchema,
    productAssemblySchema,
    testingAndValidationSchema,
    packagingAndLogisticsSchema,
  ])
  .openapi('BoxBuildSectionPayload');
