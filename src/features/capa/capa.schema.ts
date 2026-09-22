import { z } from '../../shared/zod.js';

export const CAPA_STATUSES = ['open', 'in_progress', 'closed'] as const;
export type CapaStatus = (typeof CAPA_STATUSES)[number];

// --- Request Schemas --------------------------------------------------------

export const createCapaSchema = z.object({
  ncrId: z.string().uuid('Valid NCR UUID is required').optional().nullable(),
  title: z.string().min(1, 'Title is required'),
  description: z.string().min(1, 'Triggering issue description is required'),
  rootCause: z.string().nullish(),
  immediateCorrection: z.string().nullish(),
  actionPlan: z.string().nullish(),
  verificationPlan: z.string().nullish(),
  ownerName: z.string().nullish(),
  targetDate: z.string().date().optional().nullable(),
});
export type CreateCapaInput = z.infer<typeof createCapaSchema>;

export const updateCapaSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  rootCause: z.string().nullish(),
  immediateCorrection: z.string().nullish(),
  actionPlan: z.string().nullish(),
  verificationPlan: z.string().nullish(),
  status: z.enum(CAPA_STATUSES).optional(),
  ownerName: z.string().nullish(),
  targetDate: z.string().date().optional().nullable(),
});
export type UpdateCapaInput = z.infer<typeof updateCapaSchema>;

export const listCapasQuerySchema = z.object({
  status: z.enum(CAPA_STATUSES).optional(),
  ncrId: z.string().uuid().optional(),
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListCapasQuery = z.infer<typeof listCapasQuerySchema>;

// --- Response Schemas -------------------------------------------------------

export const capaResponseSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    capaNumber: z.string(),
    ncrId: z.string().uuid().nullable(),
    ncrNumber: z.string().nullable().optional(),
    title: z.string(),
    description: z.string(),
    rootCause: z.string().nullable(),
    immediateCorrection: z.string().nullable(),
    actionPlan: z.string().nullable(),
    verificationPlan: z.string().nullable(),
    status: z.enum(CAPA_STATUSES),
    ownerName: z.string().nullable(),
    targetDate: z.string().nullable(),
    closedAt: z.string().nullable(),
    closedByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('CapaResponse');
export type CapaResponse = z.infer<typeof capaResponseSchema>;

export const capaListResponseSchema = z
  .object({
    items: z.array(capaResponseSchema),
    total: z.number().int(),
  })
  .openapi('CapaListResponse');
export type CapaListResponse = z.infer<typeof capaListResponseSchema>;
