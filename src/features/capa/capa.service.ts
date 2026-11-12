import createError from 'http-errors';
import type { Logger } from 'pino';
import type { NewCapaRow } from '../../db/schema/capa.js';
import type { FiledReportDownload } from '../../shared/pdf/report.schema.js';
import type { DocumentKindRepository } from '../document-kind/document-kind.repository.js';
import { GENERATED_DOCUMENT_KIND_CODES } from '../document-kind/document-kind.code.js';
import { ensureFiledPdf } from '../documents/documents.generated.js';
import type { DbClient } from '../../db/client.js';
import type { NcrRepository } from '../ncr/ncr.repository.js';
import { toCapaDto, toEligibleNcrDto } from './capa.dto.js';
import type { CapaRepository } from './capa.repository.js';
import {
  buildCapaReport,
  CAPA_REPORT_TEMPLATE_VERSION,
  capaReportFilename,
} from './capa.report.js';
import { renderCapaReportHtml } from './capa.report.html.js';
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
  db,
  documentKinds,
  log,
}: {
  repo: CapaRepository;
  ncrRepo: NcrRepository;
  // Where the generated report is filed, beside the org's other documents: the client its rows
  // are written through, and the kind they are filed under.
  db: DbClient;
  documentKinds: DocumentKindRepository;
  log?: Logger;
}) => {
  /**
   * Open a CAPA against an NCR.
   *
   * The NCR is re-read in the caller's org rather than trusted from the body, so a UUID lifted
   * from another tenant resolves to a 404 instead of a cross-org link.
   */
  // `_membershipId` names who acted; only the notification wrapper reads it (by position).
  const createCapa = async (
    orgId: string,
    input: CreateCapaInput,
    _membershipId?: string,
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
    _membershipId?: string,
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

  /**
   * The CAPA as a PDF, rendered on the server and kept in S3 — the PO/PI rule: rendered again only
   * when what the report says changes, and frozen once the CAPA is closed, because a closed CAPA's
   * report is the record. Built from the same read as the detail endpoint.
   *
   * Filed in `documents` like the PO and PI. A CAPA has no project of its own, so it goes in the
   * file room of its NCR's project, when that project is the org's own.
   */
  const getCapaReport = async (
    orgId: string,
    id: string,
    membershipId: string,
  ): Promise<FiledReportDownload> => {
    const capa = await getCapa(orgId, id);
    const orgName = (await repo.findOrgName(orgId)) ?? '';
    const report = buildCapaReport(capa, orgName);
    const ncr = capa.ncrId ? await ncrRepo.findNcrById(orgId, capa.ncrId) : null;
    return ensureFiledPdf(
      { db, documentKinds },
      {
        owner: { orgId, portalType: 'customer', membershipId },
        kindCode: GENERATED_DOCUMENT_KIND_CODES.capaReport,
        share:
          ncr?.projectId && ncr.projectOrgId === orgId
            ? { projectId: ncr.projectId, note: 'Generated from the CAPA' }
            : null,
        key: `capa-reports/${orgId}/${id}.pdf`,
        model: report,
        templateVersion: CAPA_REPORT_TEMPLATE_VERSION,
        frozen: capa.status === 'closed',
        filename: capaReportFilename(capa),
        renderHtml: () => renderCapaReportHtml(report, new Date()),
        log,
        logContext: { orgId, capaId: id, document: 'capa_report' },
      },
    );
  };

  return {
    createCapa,
    listEligibleNcrs,
    getCapa,
    getCapaReport,
    listCapas,
    updateCapa,
    closeCapa,
  };
};

export type CapaService = ReturnType<typeof createCapaService>;
