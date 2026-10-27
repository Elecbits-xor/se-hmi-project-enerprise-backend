import { referencedProjectIdField } from '../project-references/project-references.schema.js';
import {
  BOX_BUILD_DASHBOARD_PHASES,
  BOX_BUILD_ENGAGEMENT_MODES,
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
  projectCustomerSchema,
  withProjectOrigin,
} from '../projects/project-parties.schema.js';
import {
  BOXBUILD_SECTIONS,
  bomSetSchema,
  componentProcurementSchema,
  enclosureSchema,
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
  /*
   * Optionally link the new project to one the caller already owns (docs/43 §8). A
   * convenience on top of `POST /projects/:projectId/references`, not a second way of
   * doing it — both call the same service.
   *
   * Validated BEFORE the project is created, so naming a project you do not own is a 404
   * and not a project you did not ask for.
   */
  referencedProjectId: referencedProjectIdField,
  email: z.string().email('Invalid email address').optional(),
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
 * Final submission. `ndaRequired` is answered here rather than at project creation
 * because it is the checkbox beside the submit button — the customer decides it having
 * seen everything they just described. The create body does not carry it; the column
 * defaults to false until this call.
 */
export const submitRequirementsSchema = z.object({
  ndaRequired: z.boolean(),
});

export type SubmitRequirementsInput = z.infer<typeof submitRequirementsSchema>;

/** Sourcing or manufacturing, answered once after creation. See BOX_BUILD_ENGAGEMENT_MODES. */
export const engagementModeSchema = z.object({
  engagementMode: z.enum(BOX_BUILD_ENGAGEMENT_MODES),
});

export type EngagementModeInput = z.infer<typeof engagementModeSchema>;

/** One more stage for a sourcing project — the "Create stage" dialog's single pick. */
export const addSourcingSectionSchema = z.object({
  section: z.enum(BOXBUILD_SECTIONS),
});

export type AddSourcingSectionInput = z.infer<typeof addSourcingSectionSchema>;

export const boxbuildProjectSchema = z
  .object({
    id: z.string().uuid(),
    // Who owns the project and who there created it — see ProjectCustomer.
    customer: projectCustomerSchema,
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
    // The phase the dashboard header shows, derived from quotes, production and hold. `phase`
    // is only what is stored, and stops at IN_PRODUCTION / COMPLETED.
    dashboardPhase: z.enum(BOX_BUILD_DASHBOARD_PHASES),
    // True once production has started. Every customer edit is then refused with 409
    // BOXBUILD_IN_PRODUCTION; paying stays open.
    isProductionLocked: z.boolean(),
    requirementsSubmittedAt: z.string().datetime().nullable(),
    firmwareBoardIndexes: z.array(z.number().int()),
    /**
     * MANUFACTURING (all eight sections) or SOURCING (only `sourcingSections`). Null until the
     * customer has been asked, which the server treats as MANUFACTURING.
     */
    engagementMode: z.enum(BOX_BUILD_ENGAGEMENT_MODES).nullable(),
    // The stages a sourcing project buys, in the order they were opened. Empty otherwise.
    sourcingSections: z.array(z.enum(BOXBUILD_SECTIONS)),
    /**
     * The BOM pairs from the (project-scoped) Component Sourcing form, mirrored here so a
     * client that only has the project can still render them. Written by that section's
     * save, not by a path of their own.
     */
    bomSets: z.array(bomSetSchema),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildProject');

export type BoxBuildProject = z.infer<typeof boxbuildProjectSchema>;

// The project as its owner reads it on the customer tree: plus where it was copied from.
export const ownBoxbuildProjectSchema =
  withProjectOrigin(boxbuildProjectSchema).openapi('OwnBoxBuildProject');
export type OwnBoxBuildProject = z.infer<typeof ownBoxbuildProjectSchema>;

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

/**
 * One section as the CUSTOMER's detail read returns it, with where the payload came from.
 *
 * Until a vendor commits, that is the original the customer submitted. Once a vendor has accepted
 * the PO, the spec being built is THAT vendor's — its own copy of a section the customer changed
 * for it, the original everywhere else — so the read follows the commitment rather than continuing
 * to show a spec nobody is building. `version` above is the EFFECTIVE version: the copy's when one
 * is in play, the original's otherwise.
 *
 * Its own type rather than fields on `boxbuildSectionSchema`, because that schema is also the save
 * response, the section list, and (via `.omit().extend()`) the vendor's review payload — which
 * already answers this question for itself with `hasOwnCopy` / `originalVersion`.
 */
export const boxbuildSectionDetailSchema = boxbuildSectionSchema
  .extend({
    specSource: z.enum(['original', 'vendor_copy']),
    // The vendor whose copy this is; null when `specSource` is `original`.
    specVendorOrgId: z.string().uuid().nullable(),
  })
  .openapi('BoxBuildSectionDetail');

export type BoxBuildSectionDetail = z.infer<typeof boxbuildSectionDetailSchema>;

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
 * and a client-side "n/8" counter has no way to see either. The arithmetic is
 * `2 × boardsCount + firmwareBoardIndexes.length + 5` — fabrication and assembly once
 * per board, firmware only for the opted-in boards, and the five product-level sections
 * (component sourcing included) once.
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

/**
 * The body of saving ONE vendor's copy of a section, as the route validates it.
 *
 * `data` is left open here for the same reason the plain section save is: which of the eight
 * payload schemas applies depends on the `:section` path parameter, and middleware is built
 * before the request exists — the service resolves it. `vendorOrgId` is the vendor whose change
 * request this answers; one vendor per call, because every vendor's copy has its own version.
 */
export const vendorSpecSaveSchema = z.object({
  vendorOrgId: z.string().uuid(),
  data: z.unknown(),
});

export type VendorSpecSaveInput = z.infer<typeof vendorSpecSaveSchema>;

/** The same body, for the docs: `data` is the section payload union, so Swagger shows the real
 *  field list for each section. Never used to parse — see `vendorSpecSaveSchema`. */
export const vendorSpecSaveDocsSchema = z
  .object({
    vendorOrgId: z.string().uuid(),
    data: boxbuildSectionPayloadSchema,
  })
  .openapi('BoxBuildVendorSpecSave');

/**
 * What saving a vendor's copy did. `version` is the copy's new version — one above the original's
 * the first time, then one higher on each save — and `forwardWithdrawn` says whether the vendor's
 * forwarded quote was pulled back because it was priced against the spec that just changed.
 */
export const boxbuildVendorSpecSaveResultSchema = z
  .object({
    projectId: z.string().uuid(),
    section: z.enum(BOXBUILD_SECTIONS),
    boardIndex: z.number().int().nullable(),
    vendorOrgId: z.string().uuid(),
    originalVersion: z.number().int(),
    version: z.number().int(),
    forwardWithdrawn: z.boolean(),
  })
  .openapi('BoxBuildVendorSpecSaveResult');

export type BoxBuildVendorSpecSaveResult = z.infer<
  typeof boxbuildVendorSpecSaveResultSchema
>;
