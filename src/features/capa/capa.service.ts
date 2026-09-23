import createError from 'http-errors';
import type { NewCapaRow } from '../../db/schema/capa.js';
import type { NcrRepository } from '../ncr/ncr.repository.js';
import { toCapaDto, toEligibleNcrDto } from './capa.dto.js';
import type { CapaRepository } from './capa.repository.js';
import type {
  CapaListResponse,
  CapaResponse,
  CreateCapaInput,
  EligibleNcrListResponse,
  ListCapasQuery,
  ListEligibleNcrsQuery,
  UpdateCapaInput,
} from './capa.schema.js';

/**
 * Corrective & Preventive Action (CAPA) business logic service.
 *
 * Implements the quality continuous improvement loop:
 *   - Anchoring every CAPA to a Non-Conformance Report, validated in the caller's org
 *   - Orchestrating the 6 SimplerQMS sections (Problem Description, 5-Why Root Cause,
 *     Immediate Containment, Action Plan, Verification of Effectiveness)
 *   - Enforcing immutability once closed by Quality Leadership
 */
export const createCapaService = ({
  repo,
  ncrRepo,
}: {
  repo: CapaRepository;
  ncrRepo: NcrRepository;
}) => {
  /**
   * Open a CAPA against an NCR.
   *
   * The NCR is re-read in the caller's org rather than trusted from the body, so a UUID lifted
   * from another tenant resolves to a 404 instead of a cross-org link.
   */
  const createCapa = async (
    orgId: string,
    input: CreateCapaInput,
  ): Promise<CapaResponse> => {
    const ncr = await ncrRepo.findNcrById(orgId, input.ncrId);
    if (!ncr) {
      throw createError(404, 'Linked NCR not found in organization', {
        code: 'NCR_NOT_FOUND',
      });
    }

    const capaNumber = await repo.allocateCapaNumber(orgId);

    const row = await repo.createCapa({
      orgId,
      capaNumber,
      ncrId: input.ncrId,
      title: input.title,
      description: input.description,
      rootCause: input.rootCause ?? null,
      immediateCorrection: input.immediateCorrection ?? null,
      actionPlan: input.actionPlan ?? null,
      verificationPlan: input.verificationPlan ?? null,
      status: 'open',
      ownerName: input.ownerName ?? null,
      targetDate: input.targetDate ?? null,
    });

    return toCapaDto({ ...row, ncrNumber: ncr.ncrNumber });
  };

  const listEligibleNcrs = async (
    orgId: string,
    query: ListEligibleNcrsQuery,
  ): Promise<EligibleNcrListResponse> => {
    const { items, total } = await repo.listEligibleNcrs(orgId, query);
    return { items: items.map(toEligibleNcrDto), total };
  };

  const getCapa = async (orgId: string, id: string): Promise<CapaResponse> => {
    const row = await repo.findCapaById(orgId, id);
    if (!row) {
      throw createError(404, 'CAPA not found', { code: 'CAPA_NOT_FOUND' });
    }
    return toCapaDto(row);
  };

  const listCapas = async (
    orgId: string,
    query: ListCapasQuery,
  ): Promise<CapaListResponse> => {
    const { items, total } = await repo.listCapas(orgId, query);
    return { items: items.map(toCapaDto), total };
  };

  const updateCapa = async (
    orgId: string,
    id: string,
    input: UpdateCapaInput,
  ): Promise<CapaResponse> => {
    const existing = await repo.findCapaById(orgId, id);
    if (!existing) {
      throw createError(404, 'CAPA not found', { code: 'CAPA_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'Cannot modify an already closed CAPA', {
        code: 'CAPA_ALREADY_CLOSED',
      });
    }

    const patch: Partial<NewCapaRow> = {};
    if (input.title !== undefined) patch.title = input.title;
    if (input.description !== undefined) patch.description = input.description;
    if (input.rootCause !== undefined) patch.rootCause = input.rootCause;
    if (input.immediateCorrection !== undefined)
      patch.immediateCorrection = input.immediateCorrection;
    if (input.actionPlan !== undefined) patch.actionPlan = input.actionPlan;
    if (input.verificationPlan !== undefined)
      patch.verificationPlan = input.verificationPlan;
    if (input.status !== undefined) patch.status = input.status;
    if (input.ownerName !== undefined) patch.ownerName = input.ownerName;
    if (input.targetDate !== undefined) patch.targetDate = input.targetDate;

    const updated = await repo.updateCapa(orgId, id, patch);
    return toCapaDto({ ...updated!, ncrNumber: existing.ncrNumber });
  };

  const closeCapa = async (
    orgId: string,
    id: string,
    userName: string,
  ): Promise<CapaResponse> => {
    const existing = await repo.findCapaById(orgId, id);
    if (!existing) {
      throw createError(404, 'CAPA not found', { code: 'CAPA_NOT_FOUND' });
    }

    if (existing.status === 'closed') {
      throw createError(409, 'CAPA is already closed', {
        code: 'CAPA_ALREADY_CLOSED',
      });
    }

    const updated = await repo.updateCapa(orgId, id, {
      status: 'closed',
      closedAt: new Date(),
      closedByName: userName,
    });

    return toCapaDto({ ...updated!, ncrNumber: existing.ncrNumber });
  };

  return {
    createCapa,
    listEligibleNcrs,
    getCapa,
    listCapas,
    updateCapa,
    closeCapa,
  };
};

export type CapaService = ReturnType<typeof createCapaService>;
