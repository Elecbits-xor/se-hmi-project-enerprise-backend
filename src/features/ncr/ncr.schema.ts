import { z } from '../../shared/zod.js';

export const NCR_SEVERITIES = ['major', 'minor'] as const;
export type NcrSeverity = (typeof NCR_SEVERITIES)[number];

export const NCR_STATUSES = ['open', 'disposition_approved', 'closed'] as const;
export type NcrStatus = (typeof NCR_STATUSES)[number];

export const NCR_DISPOSITIONS = [
  'return_to_vendor',
  'scrap',
  'use_as_is',
  'rework',
  'sorting',
] as const;
export type NcrDisposition = (typeof NCR_DISPOSITIONS)[number];

// --- Request Schemas --------------------------------------------------------

export const createNcrSchema = z.object({
  materialKind: z.string().min(1, 'Material kind is required'),
  mpn: z.string().nullish(),
  vendorName: z.string().nullish(),
  iqcTaskId: z.string().uuid('Valid IQC task UUID is required').optional().nullable(),
  severity: z.enum(NCR_SEVERITIES, {
    error: 'Severity must be either "major" or "minor"',
  }),
  description: z.string().min(1, 'Deficiency description is required'),
  dueDate: z.string().date().optional().nullable(),
});
export type CreateNcrInput = z.infer<typeof createNcrSchema>;

export const updateNcrSchema = z.object({
  severity: z.enum(NCR_SEVERITIES).optional(),
  description: z.string().min(1).optional(),
  vendorName: z.string().nullish(),
  mpn: z.string().nullish(),
  dueDate: z.string().date().optional().nullable(),
  bumpRevision: z.boolean().optional(),
});
export type UpdateNcrInput = z.infer<typeof updateNcrSchema>;

export const approveDispositionSchema = z.object({
  disposition: z.enum(NCR_DISPOSITIONS, {
    error: 'Valid disposition choice is required',
  }),
  dispositionNotes: z.string().nullish(),
});
export type ApproveDispositionInput = z.infer<typeof approveDispositionSchema>;

export const listNcrsQuerySchema = z.object({
  status: z.enum(NCR_STATUSES).optional(),
  severity: z.enum(NCR_SEVERITIES).optional(),
  materialKind: z.string().optional(),
  iqcTaskId: z.string().uuid().optional(),
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListNcrsQuery = z.infer<typeof listNcrsQuerySchema>;

// --- Response Schemas -------------------------------------------------------

export const ncrResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    ncrNumber: z.string(),
    revisionNumber: z.number().int(),
    materialKind: z.string(),
    mpn: z.string().nullable(),
    vendorName: z.string().nullable(),
    iqcTaskId: z.string().uuid().nullable(),
    iqcTaskNumber: z.string().nullable().optional(),
    severity: z.enum(NCR_SEVERITIES),
    description: z.string(),
    dueDate: z.string().nullable(),
    disposition: z.enum(NCR_DISPOSITIONS).nullable(),
    dispositionNotes: z.string().nullable(),
    dispositionApprovedAt: z.string().nullable(),
    dispositionApprovedByName: z.string().nullable(),
    status: z.enum(NCR_STATUSES),
    issuedByName: z.string(),
    closedAt: z.string().nullable(),
    closedByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('NcrResponse');
export type NcrResponse = z.infer<typeof ncrResponseSchema>;

export const ncrListResponseSchema = z
  .object({
    items: z.array(ncrResponseSchema),
    total: z.number().int(),
  })
  .openapi('NcrListResponse');
export type NcrListResponse = z.infer<typeof ncrListResponseSchema>;

export const ncrSummaryResponseSchema = z
  .object({
    all: z.number().int(),
    open: z.number().int(),
    dispositionApproved: z.number().int(),
    closed: z.number().int(),
    major: z.number().int(),
    minor: z.number().int(),
  })
  .openapi('NcrSummaryResponse');
export type NcrSummaryResponse = z.infer<typeof ncrSummaryResponseSchema>;
