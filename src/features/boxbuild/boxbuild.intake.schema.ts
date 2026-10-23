import {
  BOX_BUILD_ENGAGEMENT_MODES,
  BOX_BUILD_PHASES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { projectCustomerSchema } from '../projects/project-parties.schema.js';
import { requirementQuerySchema } from './boxbuild.queries.schema.js';
import {
  boxbuildProgressSchema,
  boxbuildProjectSchema,
  boxbuildSectionSchema,
} from './boxbuild.schema.js';

/**
 * Elecbits' requirement intake: the box build projects of every customer linked to Elecbits,
 * read from Elecbits' vendor face BEFORE (and after) the customer submits — the review a draft
 * otherwise cannot get, since Elecbits only becomes an RFQ recipient at submit.
 */

const orgRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

export const intakeProjectListQuerySchema = z.object({
  search: z.string().trim().max(200).optional().openapi({
    description:
      "Matches the project's name or the customer org's name (case-insensitive).",
  }),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export type IntakeProjectListQuery = z.infer<typeof intakeProjectListQuerySchema>;

/** How far along the form is — the same arithmetic as the customer's GET …/sections. */
const intakeProgressSummarySchema = z.object({
  required: z.number().int(),
  completed: z.number().int(),
});

/**
 * The query counters. `total`, `open`, `answered` and `resolved` count QUESTIONS that have not
 * been withdrawn; `notes` counts the customer's slot notes.
 */
const intakeQueryCountsSchema = z.object({
  total: z.number().int(),
  open: z.number().int(),
  answered: z.number().int(),
  resolved: z.number().int(),
  notes: z.number().int(),
});

export const intakeProjectRowSchema = z
  .object({
    projectId: z.string().uuid(),
    projectName: z.string(),
    customer: orgRefSchema,
    phase: z.enum(BOX_BUILD_PHASES),
    engagementMode: z.enum(BOX_BUILD_ENGAGEMENT_MODES).nullable(),
    boardsCount: z.number().int(),
    totalUnits: z.number().int().nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    requirementsSubmittedAt: z.string().datetime().nullable(),
    progress: intakeProgressSummarySchema,
    queries: intakeQueryCountsSchema,
  })
  .openapi('BoxBuildIntakeProjectRow');

export type IntakeProjectRow = z.infer<typeof intakeProjectRowSchema>;

export const intakeProjectListSchema = z
  .object({
    projects: z.array(intakeProjectRowSchema),
    pagination: z.object({
      total: z.number().int(),
      limit: z.number().int(),
      offset: z.number().int(),
    }),
  })
  .openapi('BoxBuildIntakeProjectList');

export type IntakeProjectList = z.infer<typeof intakeProjectListSchema>;

/** A customer document on the project, without its storage key — the bytes are reached only
 *  through the presigned link the file route mints. */
export const intakeDocumentSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string(),
    filetype: z.string().nullable(),
    filesize: z.number().int().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('BoxBuildIntakeDocument');

export type IntakeDocument = z.infer<typeof intakeDocumentSchema>;

/**
 * The customer's GET /projects/:id DTO, with `customer.id` and `customer.name` alongside the
 * usual `customer.org` / `customer.createdByMembership` — a superset, so a client written
 * against either shape reads it.
 */
export const intakeProjectSchema = boxbuildProjectSchema
  .extend({
    customer: projectCustomerSchema.extend({
      id: z.string().uuid(),
      name: z.string(),
    }),
  })
  .openapi('BoxBuildIntakeProject');

export type IntakeProject = z.infer<typeof intakeProjectSchema>;

export const intakeProjectDetailSchema = z
  .object({
    project: intakeProjectSchema,
    // The same rows and DTO as the customer's GET …/sections.
    sections: z.array(boxbuildSectionSchema),
    progress: boxbuildProgressSchema,
    // Every customer document on the project: named by a saved section, or attached to /
    // answering a query. Not every self-share — those also hold files sent to other vendors.
    documents: z.array(intakeDocumentSchema),
    // Every kind and status, withdrawn included.
    queries: z.array(requirementQuerySchema),
  })
  .openapi('BoxBuildIntakeProjectDetail');

export type IntakeProjectDetail = z.infer<typeof intakeProjectDetailSchema>;

export const intakeFileSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string(),
    filetype: z.string(),
    filesize: z.number().int(),
    createdAt: z.string().datetime(),
    // Presigned GET with an attachment disposition, valid for a few minutes. Never store it.
    downloadUrl: z.string().url(),
  })
  .openapi('BoxBuildIntakeFile');

export type IntakeFile = z.infer<typeof intakeFileSchema>;
