import { referencedProjectIdField } from '../project-references/project-references.schema.js';
import {
  AOI_LEVELS,
  ASSEMBLY_COMPONENT_COUNT_BUCKETS,
  ASSEMBLY_SIDES,
  ASSEMBLY_TYPES,
  BOM_PROVIDERS,
  COATING_TYPES,
  COMPLIANCE_STANDARDS,
  PACKAGING_TYPES,
  SHIPPING_METHODS,
  SOLDER_PASTE_TYPES,
  WORKMANSHIP_STANDARDS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  projectCustomerSchema,
  withProjectOrigin,
} from '../projects/project-parties.schema.js';

/**
 * The four configuration groups of an assembly project, one per wizard section.
 * Extracted so the request schema (validating input) and the response schema
 * (documenting the stored jsonb) share one shape and can't drift — each is stored
 * as a jsonb column on assembly_projects.
 */

// --- 1 · Assembly project Heading data  -------------------------------------------
// name, description, buildType, assembledPcbDeliveryLeadTime

// --- 2 · Component & BOM details -------------------------------------------

/**
 * Discriminated on `acceptable`: an exact-MPN-only project has no substitution
 * question to answer, so the field is absent rather than a meaningless `false`.
 */
const alternateSchema = z.discriminatedUnion('acceptable', [
  z.object({ acceptable: z.literal(false) }),
  z.object({
    acceptable: z.literal(true),
    // Lets the line swap a part for an approved equivalent when stock runs short.
    substitutionAllowed: z.boolean().default(false),
  }),
]);

const complianceSchema = z.object({
  standards: z.array(z.enum(COMPLIANCE_STANDARDS)).default([]),
  notes: z.string().trim().optional(),
});

const componentAndBomDetailsSchema = z.object({
  // Captured, not acted on: no quoting runs for any of these values yet. When
  // sourcing lands, this is what decides which BOMs get materialized into
  // bom_line_items — see docs/12 §3.8.
  bomProvidedBy: z.enum(BOM_PROVIDERS),
  preferredVendors: z.string().trim().optional(),
  alternate: alternateSchema,
  compliance: complianceSchema.default({ standards: [] }),
});

// --- 3 · Assembly configuration ---------------------------------------------

/**
 * A declared component count: either a band, or an exact number when the customer
 * picked "custom". Both counts become derivable from the centroid once it is
 * parsed; the declared value is kept as the customer's own statement.
 */
const componentCountSchema = z.discriminatedUnion('bucket', [
  z.object({ bucket: z.enum(ASSEMBLY_COMPONENT_COUNT_BUCKETS) }),
  z.object({ bucket: z.literal('custom'), count: z.number().int().min(0) }),
]);

const solderPasteSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(SOLDER_PASTE_TYPES) }),
  z.object({ type: z.literal('custom'), spec: z.string().trim().min(1) }),
]);

/**
 * A characteristic of the board the customer declares, with optional detail text
 * once they say it is there — BGA packages, fine-pitch ICs. Discriminated on
 * `present` so the detail can't linger on a board that has neither.
 *
 * One schema shared by both because the shape is identical today; split it the
 * moment either side needs a field the other doesn't.
 *
 * `details` is optional (unlike the required fields on the unions below) because
 * the form renders it as a free-text box with a placeholder — "Eg: 1 × BGA-64
 * (0.8mm pitch)" — not as a choice that must be made.
 */
const boardFeatureSchema = z.discriminatedUnion('present', [
  z.object({ present: z.literal(false) }),
  z.object({
    present: z.literal(true),
    details: z.string().trim().optional(),
  }),
]);

/**
 * Conformal coating — protects the assembly against humidity and contaminants.
 *
 * Discriminated on `enabled`, same discipline as `inCircuitTesting` below: the
 * material and thickness exist only when a coating is actually being applied, so
 * "coating on with no material named" and "coating off but carrying a material"
 * are both unrepresentable rather than merely discouraged.
 */
const conformalCoatingSchema = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    coatingType: z.enum(COATING_TYPES),
    // Free text, not a number: thickness is quoted per material and often as a
    // range with units ("25-75 µm"), which a numeric field would flatten.
    coatingThickness: z.string().trim().optional(),
  }),
]);

const assemblyConfigurationSchema = z.object({
  assemblyType: z.enum(ASSEMBLY_TYPES),
  assemblySide: z.enum(ASSEMBLY_SIDES),
  // How many boards to build. Grouped here rather than promoted to a column
  // because the form asks it in this section — unlike sourcing_projects, where the same
  // quantity IS a column.
  boardsCount: z.number().int().positive(),
  smdComponentCount: componentCountSchema.optional(),
  thtComponentCount: componentCountSchema.optional(),
  // Stored positively ("is present") however the form words the toggle, so the
  // value reads the same way it is reasoned about downstream. Named `bga` rather
  // than `hasBga` now that each is an object — `hasBga.present` would stutter.
  bga: boardFeatureSchema.default({ present: false }),
  finePitchIcs: boardFeatureSchema.default({ present: false }),

  solderPaste: solderPasteSchema,
  conformalCoating: conformalCoatingSchema.default({ enabled: false }),
});

// --- 4 · Testing, quality & inspection --------------------------------------

/**
 * In-circuit testing — probes individual nets on a bed-of-nails fixture.
 *
 * Discriminated on `enabled` rather than a boolean plus a loose sibling object, so
 * the detail fields exist ONLY when ICT is on: "enabled with no jig owner" and
 * "disabled but carrying jig details" both become unrepresentable instead of
 * merely discouraged. Same discipline as `alternate` above.
 */
const inCircuitTestingSchema = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    // Who supplies the bed-of-nails fixture. Free text (the form offers "By
    // Customer" / "By Elecbits") so a new option needs no backend change.
    testJigProvidedBy: z.string().trim().min(1),
    remarks: z.string().trim().optional(),
  }),
]);

const testingQualityAndInspectionSchema = z.object({
  aoi: z.enum(AOI_LEVELS),
  functionalTesting: z.boolean().default(false), // FCT — powers the board against a test plan
  inCircuitTesting: inCircuitTestingSchema.default({ enabled: false }),

  // Defaults true: an X-ray is the only way to see a BGA joint.
  xrayInspection: z.boolean().default(true),
  underfillForBga: z.boolean().default(false),
  workmanshipStandard: z.enum(WORKMANSHIP_STANDARDS),
});

// --- 5 · Packaging & logistics ----------------------------------------------

const packagingAndLogisticsSchema = z.object({
  packagingType: z.enum(PACKAGING_TYPES),
  packagingNotes: z.string().trim().optional(),
  shippingMethod: z.enum(SHIPPING_METHODS),
  handlingNotes: z.string().trim().optional(),
});

// --- Create -----------------------------------------------------------------

/**
 * Create a PCB-assembly project. Every file must already be uploaded — the request
 * carries file IDs, never bytes and never S3 keys — and each must belong to the
 * caller's org and not already be linked to another project.
 *
 * Two cross-field rules are enforced here rather than in the service, because they
 * are shape rules the client can fix without any knowledge of stored state:
 *
 *  - BGA on the board means X-ray inspection cannot be waived. A bad BGA joint is a
 *    scrapped board and it is invisible to AOI, so this is rejected rather than
 *    silently overridden.
 *  - Custom packaging needs notes, otherwise the line has nothing to work from.
 */
export const createAssemblyProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().optional(),
    // Free text on purpose, matching the `text` columns behind them: the value sets
    // for both are still open (docs/12 §12.1–2), and a pg enum — or a Zod enum that
    // 400s on an unlisted value — is expensive to change once the form starts
    // sending options we haven't agreed on. Tighten both when the lists are settled.
    buildType: z.string().trim().optional(),
    // When the assembled boards reach the customer.
    assembledPcbDeliveryLeadTime: z.string().trim().optional(),

    // The BOM says what is on the board; it is linked but never quoted (see
    // componentAndBomDetails.bomProvidedBy).
    bomFileIds: z.array(z.string().uuid()).min(1).max(5),
    gerberFileIds: z.array(z.string().uuid()).min(1).max(5),
    pnpFileIds: z.array(z.string().uuid()).min(1).max(5),

    componentAndBomDetails: componentAndBomDetailsSchema,
    assemblyConfiguration: assemblyConfigurationSchema,
    testingQualityAndInspection: testingQualityAndInspectionSchema,
    /*
     * Optionally link the new project to one the caller already owns (docs/43 §8). A
     * convenience on top of `POST /projects/:projectId/references`, not a second way of
     * doing it — both call the same service.
     *
     * Validated BEFORE the project is created, so naming a project you do not own is a 404
     * and not a project you did not ask for.
     */
    referencedProjectId: referencedProjectIdField,
    packagingAndLogistics: packagingAndLogisticsSchema,
  })
  .superRefine((input, ctx) => {
    if (
      input.assemblyConfiguration.bga.present &&
      !input.testingQualityAndInspection.xrayInspection
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['testingQualityAndInspection', 'xrayInspection'],
        message: 'X-ray inspection is required when the board carries BGA components',
      });
    }
    const { packagingType, packagingNotes } = input.packagingAndLogistics;
    if (packagingType === 'custom' && !packagingNotes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['packagingAndLogistics', 'packagingNotes'],
        message: 'Packaging notes are required when the packaging type is custom',
      });
    }
  });

export type CreateAssemblyProjectInput = z.infer<typeof createAssemblyProjectSchema>;

// --- Response ---------------------------------------------------------------

/*
 * One attached file, as a screen lists it — the same three fields for all three kinds, since a
 * BOM, a gerber archive and a centroid differ in which table they came from and nothing else.
 *
 * Fab and sourcing each declare their own near-identical version (`ProjectGerberFile`,
 * `ProjectBomFile`). Three copies of one shape is one too many; consolidating them into a
 * shared schema is worth doing, and is deliberately not bundled into this change.
 */
export const projectLinkedFileSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string(),
    filesize: z.number().int(), // bytes
  })
  .openapi('ProjectLinkedFile');

/**
 * A persisted assembly project. The config groups reuse the request sub-schemas, so the
 * documented response matches exactly what was stored. Each file list comes twice: the ids,
 * and the files themselves with name and size — so a Summary can list them without reading
 * the document store.
 */
export const assemblyProjectSchema = z
  .object({
    id: z.string().uuid(),
    // Who owns the project and who there created it — see ProjectCustomer.
    customer: projectCustomerSchema,

    name: z.string(),
    description: z.string().nullable(),
    buildType: z.string().nullable(),
    assembledPcbDeliveryLeadTime: z.string().nullable(),

    /*
     * Ids and the files themselves. The ids are what create takes and what older callers read;
     * the hydrated arrays carry the name and size a Summary needs to list them, so the screen
     * does not have to read the document store to find out what a project's own files are
     * called. Fab (`gerberFiles`) and sourcing (`bomFiles`) already return both this way.
     */
    bomFileIds: z.array(z.string().uuid()),
    gerberFileIds: z.array(z.string().uuid()),
    pnpFileIds: z.array(z.string().uuid()),
    bomFiles: z.array(projectLinkedFileSchema),
    gerberFiles: z.array(projectLinkedFileSchema),
    pnpFiles: z.array(projectLinkedFileSchema),

    // The forwarded quote the customer accepted, or null. On the project so every tab knows
    // whether the RFQ is closed without reading the whole quotes list — see the DTO.
    acceptedSelectionId: z.string().uuid().nullable(),

    componentAndBomDetails: componentAndBomDetailsSchema,
    assemblyConfiguration: assemblyConfigurationSchema,
    testingQualityAndInspection: testingQualityAndInspectionSchema,
    packagingAndLogistics: packagingAndLogisticsSchema,

    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('AssemblyProject');

// The project as its owner reads it on the customer tree: plus where it was copied from.
export const ownAssemblyProjectSchema =
  withProjectOrigin(assemblyProjectSchema).openapi('OwnAssemblyProject');
