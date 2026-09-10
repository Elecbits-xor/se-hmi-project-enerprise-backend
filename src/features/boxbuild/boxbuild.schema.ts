import {
  BOX_BUILD_INDUSTRIES,
  BOX_BUILD_PAYMENT_TERMS,
  BOX_BUILD_PRODUCTION_STAGES,
  BOX_BUILD_TARGET_COST_CURRENCIES,
  DEFAULT_BOX_BUILD_PAYMENT_TERM,
} from "../../shared/constants/constants.js";
import { z } from "../../shared/zod.js";

const targetCostSchema = z.object({
  amount: z.number().positive(),
  currency: z.enum(BOX_BUILD_TARGET_COST_CURRENCIES),
});

const productionSchema = z.discriminatedUnion("stage", [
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
    .max(4, "Boards count cannot exceed 4"),
  totalUnits: z
    .number()
    .int()
    .positive()
    .min(1, "Total units must be at least 1"),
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
      message: "Invalid phone number",
    })
    .optional(),
  email: z.string().email("Invalid email address").optional(),
  ndaRequired: z.boolean().default(false),
});

export type CreateBoxBuildProjectInput = z.infer<
  typeof createBoxBuildProjectSchema
>;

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
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi("BoxBuildProject");
