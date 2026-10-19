import { z } from '../../shared/zod.js';
import {
  BIN_PURPOSES,
  IQC_INSPECTION_LEVELS,
  IQC_INSPECTION_METHODS,
  IQC_PARAMETER_APPLIES_TO,
  IQC_PARAMETER_TYPES,
  IQC_SEVERITY_CLASSES,
  IQC_TASK_STATUSES,
  MATERIAL_KINDS,
  QUALITY_STATES,
} from '../../shared/constants/constants.js';

// --- Sub-objects (Brackets & Parameters) -------------------------------------

export const aqlBracketSchema = z.object({
  min: z.number().int().min(1, 'Minimum lot size must be at least 1'),
  max: z.number().int().min(1, 'Maximum lot size must be at least 1'),
  code: z.string().min(1, 'Sample code letter is required'),
  sample: z.number().int().positive('Sample size must be greater than 0'),
  cAc: z.number().int().min(0, 'Critical Ac cannot be negative'),
  cRe: z.number().int().positive('Critical Re must be positive'),
  mAc: z.number().int().min(0, 'Major Ac cannot be negative'),
  mRe: z.number().int().positive('Major Re must be positive'),
  nAc: z.number().int().min(0, 'Minor Ac cannot be negative'),
  nRe: z.number().int().positive('Minor Re must be positive'),
});

export const checklistItemSchema = z.object({
  id: z.string().trim().min(1).optional(),
  name: z.string().min(1, 'Parameter name is required'),
  parameterType: z.enum(IQC_PARAMETER_TYPES),
  severityClass: z.enum(IQC_SEVERITY_CLASSES),
  isMandatory: z.boolean().default(true),
  evidencePhotoRequired: z.boolean().default(false),
  inspectionGuideline: z.string().nullish(),
  acceptanceCriteria: z.string().min(1, 'Acceptance criteria is required'),
  unitOfMeasure: z.string().nullish(),
  appliesTo: z.enum(IQC_PARAMETER_APPLIES_TO).default('all'),
  nominalValue: z.number().nullish(),
  toleranceMinus: z.number().nullish(),
  tolerancePlus: z.number().nullish(),
  minLimit: z.number().nullish(),
  maxLimit: z.number().nullish(),
});

// --- IQC Settings -----------------------------------------------------------

export const updateIqcSettingsSchema = z.object({
  mgrApproval: z.boolean(),
});
export type UpdateIqcSettingsInput = z.infer<typeof updateIqcSettingsSchema>;

export const iqcSettingsResponseSchema = z
  .object({
    orgId: z.string().uuid(),
    mgrApproval: z.boolean(),
    updatedAt: z.string(),
    updatedBy: z.string().nullable(),
  })
  .openapi('IqcSettingsResponse');
export type IqcSettingsResponse = z.infer<typeof iqcSettingsResponseSchema>;

// --- AQL Sampling Plans -----------------------------------------------------

export const createAqlPlanSchema = z.object({
  code: z.string().trim().min(1).optional(),
  name: z.string().min(1, 'Plan name is required').trim(),
  standard: z.string().optional(),
  inspectionLevel: z.enum(IQC_INSPECTION_LEVELS).default('II'),
  brackets: z.array(aqlBracketSchema).min(1, 'At least one lot-size bracket is required'),
  effectiveFrom: z.string().min(1, 'Effective-from date is required'),
  effectiveTo: z.string().nullish(),
  notes: z.string().optional(),
  isActive: z.boolean().default(true),
});
export type CreateAqlPlanInput = z.infer<typeof createAqlPlanSchema>;

export const updateAqlPlanSchema = createAqlPlanSchema.partial();
export type UpdateAqlPlanInput = z.infer<typeof updateAqlPlanSchema>;

export const aqlPlanResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    standard: z.string().nullable(),
    inspectionLevel: z.string(),
    version: z.number().int(),
    brackets: z.array(aqlBracketSchema),
    isActive: z.boolean(),
    effectiveFrom: z.string(),
    effectiveTo: z.string().nullable(),
    notes: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    createdByName: z.string().nullable(),
    updatedByName: z.string().nullable(),
  })
  .openapi('AqlPlanResponse');
export type AqlPlanResponse = z.infer<typeof aqlPlanResponseSchema>;

export const aqlPlanListResponseSchema = z
  .object({
    items: z.array(aqlPlanResponseSchema),
    total: z.number().int(),
  })
  .openapi('AqlPlanListResponse');
export type AqlPlanListResponse = z.infer<typeof aqlPlanListResponseSchema>;

export const resolveSamplingQuerySchema = z.object({
  lotSize: z.coerce.number().int().positive('Lot size must be greater than 0'),
});
export type ResolveSamplingQuery = z.infer<typeof resolveSamplingQuerySchema>;

export const samplingResolutionResponseSchema = z
  .object({
    planId: z.string().uuid(),
    planCode: z.string(),
    lotSize: z.number().int(),
    sampleCodeLetter: z.string(),
    sampleSize: z.number().int(),
    criticalAc: z.number().int(),
    criticalRe: z.number().int(),
    majorAc: z.number().int(),
    majorRe: z.number().int(),
    minorAc: z.number().int(),
    minorRe: z.number().int(),
  })
  .openapi('SamplingResolutionResponse');
export type SamplingResolutionResponse = z.infer<typeof samplingResolutionResponseSchema>;

// --- Checklists & Versioning ------------------------------------------------

export const listChecklistsQuerySchema = z.object({
  materialKind: z.enum(MATERIAL_KINDS).optional(),
  isActive: z.coerce.boolean().optional(),
});
export type ListChecklistsQuery = z.infer<typeof listChecklistsQuerySchema>;

export const createChecklistSchema = z.object({
  code: z.string().trim().min(1).optional(),
  name: z.string().min(1, 'Checklist name is required').trim(),
  materialKind: z.enum(MATERIAL_KINDS),
  inspectionMethod: z.enum(IQC_INSPECTION_METHODS).default('sample_based'),
  aqlPlanId: z.string().uuid().nullish(),
  items: z
    .array(checklistItemSchema)
    .min(1, 'Checklist must contain at least one parameter'),
  isActive: z.boolean().default(true),
});
export type CreateChecklistInput = z.infer<typeof createChecklistSchema>;

export const updateChecklistSchema = z.object({
  name: z.string().min(1).optional(),
  inspectionMethod: z.enum(IQC_INSPECTION_METHODS).optional(),
  aqlPlanId: z.string().uuid().nullish(),
  items: z.array(checklistItemSchema).min(1).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateChecklistInput = z.infer<typeof updateChecklistSchema>;

export const checklistResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    materialKind: z.enum(MATERIAL_KINDS),
    inspectionMethod: z.enum(IQC_INSPECTION_METHODS),
    aqlPlanId: z.string().uuid().nullable(),
    aqlPlanCode: z.string().nullable(),
    aqlPlanName: z.string().nullable(),
    version: z.number().int(),
    versionCode: z.string(),
    items: z.array(checklistItemSchema),
    itemCount: z.number().int(),
    isActive: z.boolean(),
    publishedByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('ChecklistResponse');
export type ChecklistResponse = z.infer<typeof checklistResponseSchema>;

export const checklistListResponseSchema = z
  .object({
    items: z.array(checklistResponseSchema),
    total: z.number().int(),
  })
  .openapi('ChecklistListResponse');
export type ChecklistListResponse = z.infer<typeof checklistListResponseSchema>;

// --- Audit Logs -------------------------------------------------------------

export const listIqcAuditLogsQuerySchema = z.object({
  eventType: z.string().optional(),
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListIqcAuditLogsQuery = z.infer<typeof listIqcAuditLogsQuerySchema>;

export const iqcAuditLogResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    eventType: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    actorName: z.string().nullable(),
    details: z.unknown(),
    note: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi('IqcAuditLogResponse');
export type IqcAuditLogResponse = z.infer<typeof iqcAuditLogResponseSchema>;

export const iqcAuditLogListResponseSchema = z
  .object({
    items: z.array(iqcAuditLogResponseSchema),
    total: z.number().int(),
  })
  .openapi('IqcAuditLogListResponse');
export type IqcAuditLogListResponse = z.infer<typeof iqcAuditLogListResponseSchema>;

// --- Generic Action Response ------------------------------------------------

export const iqcActionResponseSchema = z
  .object({
    success: z.boolean(),
    message: z.string(),
  })
  .openapi('IqcActionResponse');
export type IqcActionResponse = z.infer<typeof iqcActionResponseSchema>;

// --- IQC Tasks (Execution Queue & Bench) ------------------------------------

export const listIqcTasksQuerySchema = z.object({
  status: z.enum(IQC_TASK_STATUSES).optional(),
  grnId: z.string().uuid().optional(),
  mpn: z.string().optional(),
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListIqcTasksQuery = z.infer<typeof listIqcTasksQuerySchema>;

export const assignTaskSchema = z.object({
  assignedInspectorMembershipId: z
    .string()
    .uuid('Valid inspector membership UUID is required'),
  dueDate: z.string().datetime().optional().nullable(),
});
export type AssignTaskInput = z.infer<typeof assignTaskSchema>;

export const iqcAttachmentSchema = z.object({
  documentId: z.string().uuid('Valid document UUID is required'),
  filename: z.string().optional().nullable(),
  type: z.string().optional().nullable(),
  size: z.number().int().nonnegative().optional().nullable(),
});
export type IqcAttachment = z.infer<typeof iqcAttachmentSchema>;

export const parameterResultItemSchema = z.object({
  parameterId: z.string().min(1, 'Parameter ID is required'),
  name: z.string().min(1, 'Parameter name is required'),
  status: z.enum(['pass', 'fail']),
  measuredValue: z.union([z.number(), z.string()]).optional().nullable(),
  // Single photo fields
  photoUrl: z.string().optional().nullable(),
  documentId: z.string().uuid().optional().nullable(),
  filename: z.string().optional().nullable(),
  type: z.string().optional().nullable(),
  size: z.number().int().nonnegative().optional().nullable(),
  attachment: iqcAttachmentSchema.optional().nullable(),
  // Multiple photos / attachments
  photos: z.array(iqcAttachmentSchema).default([]),
  attachments: z.array(iqcAttachmentSchema).default([]),
  notes: z.string().optional().nullable(),
});
export type ParameterResultItem = z.infer<typeof parameterResultItemSchema>;

/**
 * One recorded defect, hung off the checklist parameter that failed.
 *
 * There is no defect catalog: the checklist item IS the taxonomy. `parameterId` and `name` say
 * which check failed, `severityClass` is copied from that check's own classification rather than
 * chosen separately, and `notes` is the inspector's account of what was actually wrong. That
 * copy is deliberate - the checklist is versioned and an item's severity can be re-published
 * later, so the inspection has to keep the classification that was in force when it was filed.
 */
export const defectSummaryItemSchema = z.object({
  parameterId: z.string().min(1, 'Parameter ID is required'),
  name: z.string().min(1, 'Parameter name is required'),
  severityClass: z.enum(IQC_SEVERITY_CLASSES),
  affectedUnits: z.number().int().positive().default(1),
  // Single photo fields
  photoUrl: z.string().optional().nullable(),
  documentId: z.string().uuid().optional().nullable(),
  filename: z.string().optional().nullable(),
  type: z.string().optional().nullable(),
  size: z.number().int().nonnegative().optional().nullable(),
  attachment: iqcAttachmentSchema.optional().nullable(),
  // Multiple photos / attachments
  photos: z.array(iqcAttachmentSchema).default([]),
  attachments: z.array(iqcAttachmentSchema).default([]),
  notes: z.string().optional().nullable(),
});
export type DefectSummaryItem = z.infer<typeof defectSummaryItemSchema>;

export const submitInspectionSchema = z.object({
  inspectedQty: z.number().int().positive('Inspected quantity must be at least 1'),
  passedQty: z.number().int().min(0, 'Passed quantity cannot be negative'),
  failedQty: z.number().int().min(0, 'Failed quantity cannot be negative'),
  parameterResults: z.array(parameterResultItemSchema),
  defectSummary: z.array(defectSummaryItemSchema).default([]),
  componentPhotos: z.array(iqcAttachmentSchema).default([]),
  attachments: z.array(iqcAttachmentSchema).default([]),
});
export type SubmitInspectionInput = z.infer<typeof submitInspectionSchema>;

export const approveTaskSchema = z.object({
  notes: z.string().trim().optional().nullable(),
  /**
   * WHERE the released material lands, when the receipt does not already say.
   *
   * Approval is the right moment to ask: it is the decision that turns inspected goods into
   * stock, and stock has to name a bin. Asking here rather than refusing means a quality verdict
   * is never blocked because somebody left a field empty on a receipt days earlier — which is
   * what an inspector standing at the bench would rightly find absurd.
   *
   * Ignored when the inward already names a warehouse; the receipt wins, because the rest of its
   * lines have already landed there and splitting one receipt across buildings by accident is
   * worse than the question being asked twice.
   */
  warehouseId: z.string().uuid().optional(),
});

/**
 * The storage bin an approved lot is put away into.
 *
 * `binId` must name an active bin in this org. Receiving, quality-hold, and scrap bins are
 * refused in the service: those are system bins, and passed quantity does not belong in them.
 * A bin whose category rule does not take the part is refused (409 BIN_CATEGORY_MISMATCH) unless
 * `allowCategoryMismatch` says the person chose it knowingly.
 */
export const putAwayTaskSchema = z
  .object({
    binId: z.string().uuid(),
    allowCategoryMismatch: z.boolean().optional(),
  })
  .strict();
export type PutAwayTaskInput = z.infer<typeof putAwayTaskSchema>;
export type ApproveTaskInput = z.infer<typeof approveTaskSchema>;

export const rejectTaskSchema = z.object({
  reason: z.string().trim().min(1, 'Rejection reason is required'),
  notes: z.string().trim().optional().nullable(),
  /**
   * Where the rejected lot is held, when the receipt does not already say — the same question
   * approval asks, for the same reason: a rejection moves the whole lot to the hold rack, and that
   * rack belongs to one building. Ignored when the inward already names a warehouse.
   */
  warehouseId: z.string().uuid().optional(),
});
export type RejectTaskInput = z.infer<typeof rejectTaskSchema>;

export const requestReinspectionSchema = z.object({
  directive: z.string().trim().min(1, 'Re-inspection directive is required'),
});
export type RequestReinspectionInput = z.infer<typeof requestReinspectionSchema>;

export const generateTasksFromGrnSchema = z.object({
  grnId: z.string().uuid('Valid GRN UUID is required'),
});
export type GenerateTasksFromGrnInput = z.infer<typeof generateTasksFromGrnSchema>;

export const updateTaskSampleSchema = z.object({
  inspectionMethod: z.enum(['sample_based', '100_percent', 'custom_sample']).optional(),
  aqlPlanId: z.string().uuid().nullable().optional(),
  sampleSize: z.number().int().min(1, 'Sample size must be at least 1').optional(),
  requiredInspQty: z
    .number()
    .int()
    .min(1, 'Required inspection quantity must be at least 1')
    .optional(),
  notes: z.string().trim().optional(),
});
export type UpdateTaskSampleInput = z.infer<typeof updateTaskSampleSchema>;

export const iqcTimelineItemSchema = z.object({
  id: z.string().uuid(),
  eventType: z.string(),
  title: z.string(),
  note: z.string().nullable().optional(),
  actorName: z.string().nullable().optional(),
  createdAt: z.string(),
  details: z.record(z.string(), z.unknown()).optional().nullable(),
});
export type IqcTimelineItem = z.infer<typeof iqcTimelineItemSchema>;

/** One shelf holding part of this inspection's quantity, as the ledger has it now. */
export const iqcTaskLocationSchema = z
  .object({
    binId: z.string().uuid(),
    binCode: z.string(),
    // `receiving` means released but not yet put away; null on a bin from before purposes.
    binPurpose: z.enum(BIN_PURPOSES).nullable(),
    warehouseId: z.string().uuid(),
    warehouseName: z.string(),
    qualityState: z.enum(QUALITY_STATES),
    quantity: z.number().int(),
    lotCode: z.string().nullable(),
  })
  .openapi('IqcTaskLocation');

export const iqcTaskResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    taskNumber: z.string(),
    grnId: z.string().uuid(),
    grnNumber: z.string(),
    grnLineId: z.string().uuid(),
    lineNo: z.number().int(),
    lotNumber: z.string().nullable(),
    manufacturingDate: z.string().nullable().optional(),
    expiryDate: z.string().nullable().optional(),
    packaging: z.string().nullable(),
    receivedQty: z.number().int(),
    acceptedQty: z.number().int().nullable().optional(),
    rejectedQty: z.number().int().nullable().optional(),
    mpn: z.string(),
    manufacturer: z.string().nullable(),
    materialKind: z.string(),
    cpn: z.string().nullable(),
    description: z.string().nullable(),
    msl: z.string().nullable(),
    rohsStatus: z.string().nullable(),
    unit: z.string().nullable(),
    manufacturerLotCode: z.string().nullable(),
    vendorName: z.string().nullable(),
    // The receipt's destination warehouse, so the approve screen knows whether it still has to
    // ask where the released material lands. Null means nobody has said yet.
    warehouseId: z.string().uuid().nullable(),
    poNumber: z.string().nullable(),
    checklistId: z.string().uuid(),
    checklistCode: z.string(),
    checklistName: z.string(),
    aqlPlanId: z.string().uuid().nullable(),
    aqlPlanCode: z.string().nullable(),
    aqlPlanName: z.string().nullable().optional(),
    aqlPlanStandard: z.string().nullable().optional(),
    aqlPlanInspectionLevel: z.string().nullable().optional(),
    aqlPlanBrackets: z.array(z.unknown()).nullable().optional(),
    aqlPlanNotes: z.string().nullable().optional(),
    inspectionMethod: z.string(),
    sampleSize: z.number().int().nullable(),
    requiredInspQty: z.number().int(),
    inspectedQty: z.number().int(),
    passedQty: z.number().int(),
    failedQty: z.number().int(),
    status: z.enum(IQC_TASK_STATUSES),
    qualityHold: z.boolean(),
    assignedInspectorMembershipId: z.string().uuid().nullable(),
    assignedInspectorName: z.string().nullable(),
    dueDate: z.string().nullable(),
    inspectedByMembershipId: z.string().uuid().nullable(),
    inspectedByName: z.string().nullable(),
    inspectedAt: z.string().nullable(),
    managerApprovedByMembershipId: z.string().uuid().nullable(),
    managerApprovedByName: z.string().nullable(),
    managerApprovedAt: z.string().nullable(),
    managerNotes: z.string().nullable(),
    reinspectionCount: z.number().int(),
    reinspectionDirective: z.string().nullable().optional(),
    reinspectionHistory: z.array(z.unknown()).optional(),
    parameterResults: z.array(z.unknown()).optional(),
    defectSummary: z.array(z.unknown()).optional(),
    checklistItems: z.array(z.unknown()).optional(),
    timeline: z.array(iqcTimelineItemSchema).optional(),
    /*
     * The org's own number for the part, and where this inspection's quantity sits now. Both are
     * read from the ledger rather than stored on the task, so a later move is reflected without
     * the record claiming a shelf it no longer occupies.
     */
    ipn: z.string().nullable().optional(),
    // The category the part is, or will be, filed under: the item's own once it exists, else what
    // it was ordered as (same rule as the inward line).
    category: z.object({ code: z.string(), name: z.string() }).nullable().optional(),
    locations: z.array(iqcTaskLocationSchema).optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('IqcTaskResponse');
export type IqcTaskResponse = z.infer<typeof iqcTaskResponseSchema>;

export const iqcTaskListItemSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    taskNumber: z.string(),
    grnId: z.string().uuid(),
    grnNumber: z.string(),
    grnLineId: z.string().uuid(),
    lineNo: z.number().int(),
    lotNumber: z.string().nullable(),
    manufacturingDate: z.string().nullable().optional(),
    expiryDate: z.string().nullable().optional(),
    packaging: z.string().nullable(),
    receivedQty: z.number().int(),
    acceptedQty: z.number().int().nullable().optional(),
    rejectedQty: z.number().int().nullable().optional(),
    mpn: z.string(),
    manufacturer: z.string().nullable(),
    materialKind: z.string(),
    cpn: z.string().nullable(),
    description: z.string().nullable(),
    msl: z.string().nullable(),
    rohsStatus: z.string().nullable(),
    unit: z.string().nullable(),
    manufacturerLotCode: z.string().nullable(),
    vendorName: z.string().nullable(),
    // The receipt's destination warehouse, so the approve screen knows whether it still has to
    // ask where the released material lands. Null means nobody has said yet.
    warehouseId: z.string().uuid().nullable(),
    poNumber: z.string().nullable(),
    checklistId: z.string().uuid(),
    checklistCode: z.string(),
    checklistName: z.string(),
    aqlPlanId: z.string().uuid().nullable(),
    aqlPlanCode: z.string().nullable(),
    inspectionMethod: z.string(),
    sampleSize: z.number().int().nullable(),
    requiredInspQty: z.number().int(),
    inspectedQty: z.number().int(),
    passedQty: z.number().int(),
    failedQty: z.number().int(),
    status: z.enum(IQC_TASK_STATUSES),
    qualityHold: z.boolean(),
    assignedInspectorMembershipId: z.string().uuid().nullable(),
    assignedInspectorName: z.string().nullable(),
    dueDate: z.string().nullable(),
    inspectedByMembershipId: z.string().uuid().nullable(),
    inspectedByName: z.string().nullable(),
    inspectedAt: z.string().nullable(),
    managerApprovedByMembershipId: z.string().uuid().nullable(),
    managerApprovedByName: z.string().nullable(),
    managerApprovedAt: z.string().nullable(),
    managerNotes: z.string().nullable(),
    reinspectionCount: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('IqcTaskListItem');
export type IqcTaskListItem = z.infer<typeof iqcTaskListItemSchema>;

export const iqcTaskTimelineResponseSchema = z
  .object({
    taskId: z.string().uuid(),
    taskNumber: z.string(),
    timeline: z.array(iqcTimelineItemSchema),
  })
  .openapi('IqcTaskTimelineResponse');
export type IqcTaskTimelineResponse = z.infer<typeof iqcTaskTimelineResponseSchema>;

export const iqcTaskListResponseSchema = z
  .object({
    items: z.array(iqcTaskListItemSchema),
    total: z.number().int(),
  })
  .openapi('IqcTaskListResponse');
export type IqcTaskListResponse = z.infer<typeof iqcTaskListResponseSchema>;

export const iqcTasksSummaryResponseSchema = z
  .object({
    all: z.number().int(),
    awaitingIqc: z.number().int(),
    inProgress: z.number().int(),
    pendingApproval: z.number().int(),
    approved: z.number().int(),
    rejected: z.number().int(),
    qualityHold: z.number().int(),
  })
  .openapi('IqcTasksSummaryResponse');
export type IqcTasksSummaryResponse = z.infer<typeof iqcTasksSummaryResponseSchema>;
