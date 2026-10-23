import {
  BOX_BUILD_REQUIREMENT_QUERY_ACTIONS,
  BOX_BUILD_REQUIREMENT_QUERY_KINDS,
  BOX_BUILD_REQUIREMENT_QUERY_STATUSES,
  BOX_BUILD_REQUIREMENT_RESPONSE_KINDS,
  DEFAULT_BOX_BUILD_REQUIREMENT_RESPONSE_KIND,
  MAX_BOX_BUILD_BOARDS,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { BOXBUILD_SECTIONS, fileRefSchema } from './boxbuild-sections/index.js';

/**
 * Requirement queries: the gap questions Elecbits raises about a customer's requirement files,
 * the customer's answers, and the notes a customer leaves against a checklist file slot instead
 * of a file. Request and response schemas for both trees, plus the two section-file bodies the
 * checklist's upload buttons send.
 */

/** How many files one answer, one question's references, or one attach may carry. */
const MAX_FILES = 20;

/**
 * The highest position a question may be given. The column is a Postgres `integer`: an
 * unbounded value past its range is a 500 on insert, and one stored at its very top would make
 * "after the last question" overflow for every later question raised without a position.
 */
const MAX_SORT_ORDER = 1_000_000;

// ── Customer requests ────────────────────────────────────────────────────────

/**
 * The customer's answer: text, files, or both. Neither is required on its own whatever the
 * question's `responseKind` says — "there is no such file, here is why" must always be sayable —
 * but an answer with neither is refused rather than stored as an empty reply.
 */
export const answerRequirementQuerySchema = z
  .object({
    text: z.string().trim().max(4000).optional(),
    files: z.array(fileRefSchema).max(MAX_FILES).optional(),
  })
  .refine((body) => Boolean(body.text) || (body.files?.length ?? 0) > 0, {
    message: 'Provide `text`, at least one file, or both',
  });

export type AnswerRequirementQueryInput = z.infer<typeof answerRequirementQuerySchema>;

/**
 * A note in place of a file, keyed by the checklist slot it stands in for. Written whole on
 * every PUT: the slot either has a note or it does not, so there is nothing to patch.
 */
export const slotNoteSchema = z.object({
  section: z.enum(BOXBUILD_SECTIONS),
  boardIndex: z.number().int().min(1).max(MAX_BOX_BUILD_BOARDS).nullable(),
  slotKey: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(2000),
});

export type SlotNoteInput = z.infer<typeof slotNoteSchema>;

/**
 * Files attached to one slot of a saved section from outside the form. `path` names the slot
 * (`files.drillFiles`, `bomSets.0.electronicBomFiles`, …) and must be one of the section's
 * whitelisted paths; the server merges, it never takes a whole payload from this call.
 */
export const sectionFilesAttachSchema = z.object({
  path: z.string().trim().min(1).max(200),
  files: z.array(fileRefSchema).min(1).max(MAX_FILES),
});

export type SectionFilesAttachInput = z.infer<typeof sectionFilesAttachSchema>;

/** One document taken back out of one slot. */
export const sectionFileRemoveSchema = z.object({
  path: z.string().trim().min(1).max(200),
  documentId: z.string().uuid(),
});

export type SectionFileRemoveInput = z.infer<typeof sectionFileRemoveSchema>;

// ── Operator (Elecbits) requests ─────────────────────────────────────────────

/**
 * The fields of one question, without defaults: the create body adds them, the PATCH body
 * makes every one optional. Kept as one list so the two cannot validate a field differently.
 */
const queryFields = {
  title: z.string().trim().min(1).max(300),
  detail: z.string().trim().max(4000).nullable(),
  category: z.string().trim().max(40).nullable(),
  section: z.enum(BOXBUILD_SECTIONS).nullable(),
  boardIndex: z.number().int().min(1).max(MAX_BOX_BUILD_BOARDS).nullable(),
  // Checked against the section's whitelist in the service, which knows the section.
  targetPath: z.string().trim().min(1).max(200).nullable(),
  responseKind: z.enum(BOX_BUILD_REQUIREMENT_RESPONSE_KINDS),
  isBlocking: z.boolean(),
  sortOrder: z.number().int().min(0).max(MAX_SORT_ORDER),
  // The customer's files already on the project that Elecbits points at ("see page 3 of this
  // BOM"). Rebuilt from the stored documents in the service, so only `documentId` really counts.
  attachments: z.array(fileRefSchema).max(MAX_FILES),
};

export const requirementQueryInputSchema = z.object({
  title: queryFields.title,
  detail: queryFields.detail.optional(),
  category: queryFields.category.optional(),
  section: queryFields.section.optional(),
  boardIndex: queryFields.boardIndex.optional(),
  targetPath: queryFields.targetPath.optional(),
  responseKind: queryFields.responseKind.default(
    DEFAULT_BOX_BUILD_REQUIREMENT_RESPONSE_KIND,
  ),
  isBlocking: queryFields.isBlocking.default(true),
  // Omitted: placed after the project's current last question.
  sortOrder: queryFields.sortOrder.optional(),
  attachments: queryFields.attachments.default([]),
});

export type RequirementQueryInput = z.infer<typeof requirementQueryInputSchema>;

/** A review's worth of questions in one call — the gap list is written up at once, not one by one. */
export const createRequirementQueriesSchema = z.object({
  queries: z.array(requirementQueryInputSchema).min(1).max(50),
});

export type CreateRequirementQueriesInput = z.infer<
  typeof createRequirementQueriesSchema
>;

/**
 * Edit a question's fields, move it (`action`), leave a review note — any mix. A PATCH with
 * nothing in it is refused rather than answered 200, which would hide a client bug.
 */
export const requirementQueryPatchSchema = z
  .object({
    title: queryFields.title.optional(),
    detail: queryFields.detail.optional(),
    category: queryFields.category.optional(),
    section: queryFields.section.optional(),
    boardIndex: queryFields.boardIndex.optional(),
    targetPath: queryFields.targetPath.optional(),
    responseKind: queryFields.responseKind.optional(),
    isBlocking: queryFields.isBlocking.optional(),
    sortOrder: queryFields.sortOrder.optional(),
    attachments: queryFields.attachments.optional(),
    action: z.enum(BOX_BUILD_REQUIREMENT_QUERY_ACTIONS).optional(),
    reviewNote: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Provide at least one field, an `action`, or a `reviewNote`',
  });

export type RequirementQueryPatchInput = z.infer<typeof requirementQueryPatchSchema>;

// ── Responses ────────────────────────────────────────────────────────────────

/**
 * One question or slot note, as both trees read it.
 *
 * `targetPath` is where an answer's files are ALSO copied, into the section payload, while the
 * project is a draft — so a missing file answered here shows up in the form and the checklist
 * as if it had been uploaded there. The files always stay on the answer as well.
 */
export const requirementQuerySchema = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    kind: z.enum(BOX_BUILD_REQUIREMENT_QUERY_KINDS),
    // The question, or — for a slot note — the label of the slot.
    title: z.string(),
    detail: z.string().nullable(),
    category: z.string().nullable(),
    section: z.enum(BOXBUILD_SECTIONS).nullable(),
    boardIndex: z.number().int().nullable(),
    slotKey: z.string().nullable(),
    targetPath: z.string().nullable(),
    responseKind: z.enum(BOX_BUILD_REQUIREMENT_RESPONSE_KINDS),
    // An open blocking question refuses the requirement submit (409 BOXBUILD_QUERIES_OPEN).
    isBlocking: z.boolean(),
    sortOrder: z.number().int(),
    attachments: z.array(fileRefSchema),
    status: z.enum(BOX_BUILD_REQUIREMENT_QUERY_STATUSES),
    answerText: z.string().nullable(),
    answerFiles: z.array(fileRefSchema),
    answeredAt: z.string().datetime().nullable(),
    // Null until answered, and when the member who answered never set a name.
    answeredBy: z.object({ name: z.string() }).nullable(),
    // Elecbits' note when it resolved or reopened the query.
    reviewNote: z.string().nullable(),
    resolvedAt: z.string().datetime().nullable(),
    // Who asked. Null for a slot note, which the customer wrote itself. `name` is null when
    // the member never set one or has since been removed.
    raisedBy: z.object({ orgName: z.string(), name: z.string().nullable() }).nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('BoxBuildRequirementQuery');

export type RequirementQuery = z.infer<typeof requirementQuerySchema>;

export const requirementQueryListSchema = z
  .object({ queries: z.array(requirementQuerySchema) })
  .openapi('BoxBuildRequirementQueryList');

export type RequirementQueryList = z.infer<typeof requirementQueryListSchema>;

/**
 * An answer, and whether its files were also copied into the section slot the question names.
 * False when the question names no slot, the section is not saved yet, the project is past its
 * draft, or the slot could not take them — the files are still on the answer either way.
 */
export const requirementQueryAnswerResultSchema = z
  .object({
    query: requirementQuerySchema,
    mappedToSection: z.boolean(),
  })
  .openapi('BoxBuildRequirementQueryAnswerResult');

export type RequirementQueryAnswerResult = z.infer<
  typeof requirementQueryAnswerResultSchema
>;
