import {
  ALTERNATE_SUGGESTIONS,
  CURRENCIES,
  DEFAULT_PAYMENT_TERM,
  PAYMENT_TERMS,
  PRODUCTION_STAGES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * The conditional groups of a project. Extracted so the request schema (validating
 * input) and the response schema (documenting the stored jsonb) share one shape and
 * can't drift. Each is stored as a jsonb column in cs_projects.
 */
const certificationSchema = z.discriminatedUnion('required', [
  z.object({ required: z.literal(false) }),
  z.object({ required: z.literal(true), type: z.array(z.string()).min(1) }),
]);

const productionSchema = z.discriminatedUnion('stage', [
  z.object({
    stage: z.literal(PRODUCTION_STAGES[0]), // 'ongoing'
    targetCost: z.object({
      amount: z.number().positive(),
      currency: z.enum(CURRENCIES),
    }),
    annualVolume: z.number().int().min(0),
  }),
  z.object({
    stage: z.literal(PRODUCTION_STAGES[1]), // 'new_project'
    annualVolumeProjection: z.number().int().min(0),
  }),
]);

const alternateSchema = z.discriminatedUnion('acceptable', [
  z.object({ acceptable: z.literal(false) }),
  z.object({
    acceptable: z.literal(true),
    suggestion: z.enum(ALTERNATE_SUGGESTIONS),
  }),
]);

const paymentTermsSchema = z.literal(PAYMENT_TERMS);

/**
 * Create a component-sourcing project. Several fields are conditional — modelled
 * with discriminated unions and stored as jsonb in cs_projects. The BOM must
 * already be uploaded; `bomFileIds` links them to this project.
 */
export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  boardsCount: z.number().int().positive(),
  description: z.string().trim().optional(),
  // One or more already-uploaded BOMs to attach to this project (many BOMs -> one
  // project). Each must belong to the org and not already be linked elsewhere.
  bomFileIds: z.array(z.string().uuid()).min(1).max(5),
  certification: certificationSchema.default({ required: false }),
  production: productionSchema,
  preferredPaymentTerms: paymentTermsSchema.default(DEFAULT_PAYMENT_TERM),
  alternate: alternateSchema.default({ acceptable: true, suggestion: 'by_elecbits' }),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;

/**
 * A persisted project as returned to the caller. The conditional groups reuse the
 * request sub-schemas, so the documented response matches exactly what was stored.
 */
export const projectSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    createdByMembershipId: z.string().uuid().nullable(),
    name: z.string(),
    boardsCount: z.number().int(),
    description: z.string().nullable(),
    preferredPaymentTerms: paymentTermsSchema,
    certification: certificationSchema,
    production: productionSchema,
    alternate: alternateSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('Project');
