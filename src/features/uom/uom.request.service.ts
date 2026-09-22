import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { uomCodeOf } from './uom.code.js';
import { toUom, toUomRequest } from './uom.dto.js';
import type { UomRepository } from './uom.repository.js';
import { isPendingRequestClash } from './uom.request.repository.js';
import type {
  UomRequestDecision,
  UomRequestRepository,
} from './uom.request.repository.js';
import type {
  ApproveUomRequestInput,
  CreateUomRequestInput,
  ListUomRequestsQuery,
} from './uom.schema.js';
import { withConflict } from './uom.service.js';
import type { Uom, UomRequest, UomRequestList } from './uom.types.js';

/**
 * Business logic for organizations' requests for new units — the one way an organization adds to
 * a list only the platform writes.
 *
 * The org side asks and reads its own requests; the platform side reads every org's and decides.
 * A decision is final: `approved` creates the unit, `rejected` carries the reason the org sees, and
 * neither can be decided twice (the repository re-checks under a row lock).
 */
export const createUomRequestService = (deps: {
  repo: UomRequestRepository;
  uomRepo: UomRepository;
}) => {
  const { repo, uomRepo } = deps;

  /** One request, or a 404. A malformed id is a 404 too — it names no request either way. */
  const load = async (id: string, orgId?: string) => {
    const row = isUuid(id) ? await repo.findById(id, orgId) : undefined;
    if (!row) {
      throw createError(404, 'Unit request not found', { code: 'UOM_REQUEST_NOT_FOUND' });
    }
    return row;
  };

  /** A decision that found the request already decided, or gone, answered the same way. */
  const assertDecided = (decision: UomRequestDecision): void => {
    if (decision.outcome === 'not_found') {
      throw createError(404, 'Unit request not found', { code: 'UOM_REQUEST_NOT_FOUND' });
    }
    if (decision.outcome === 'not_pending') {
      throw createError(409, `This request has already been ${decision.status}`, {
        code: 'UOM_REQUEST_NOT_PENDING',
        details: { status: decision.status },
      });
    }
  };

  /**
   * File a request (org). Refused up front when the list already has the unit — by name, or by the
   * symbol it would print — because staff could only turn it down, and the org is better served by
   * being pointed at the unit it can already pick. The existing unit may be DISABLED; the details
   * say so, since then the answer is to ask for it back rather than for a new one.
   */
  const create = async (
    input: CreateUomRequestInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<UomRequest> => {
    const existing = await uomRepo.findClash(input.name, input.symbol);
    if (existing) {
      throw createError(
        409,
        `The unit ${existing.name} (${existing.symbol}) already exists`,
        {
          code: 'UOM_ALREADY_EXISTS',
          details: { uom: { code: existing.code, status: existing.status } },
        },
      );
    }

    let created;
    try {
      created = await repo.create({
        orgId: ctx.orgId,
        requestedByMembershipId: ctx.membershipId,
        name: input.name,
        symbol: input.symbol,
        category: input.category,
        reason: input.reason ?? null,
      });
    } catch (err) {
      if (!isPendingRequestClash(err)) throw err;
      throw createError(
        409,
        'A request for this unit is already waiting for a decision',
        {
          code: 'UOM_REQUEST_PENDING',
        },
      );
    }

    return toUomRequest(await load(created.id));
  };

  /** The org's own requests, newest first. */
  const listForOrg = async (
    orgId: string,
    query: ListUomRequestsQuery,
  ): Promise<UomRequestList> => {
    const { rows, total } = await repo.list({ orgId, ...query });
    return {
      requests: rows.map(toUomRequest),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /** The platform's queue across every org, pending first. */
  const list = async (query: ListUomRequestsQuery): Promise<UomRequestList> => {
    const { rows, total } = await repo.list(query);
    return {
      requests: rows.map(toUomRequest),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /**
   * Approve (platform): create the unit — as asked, or with the corrections staff send — and link
   * it to the request. A name or symbol taken since the request was filed is the same 409 a direct
   * create gets, and the request stays pending so staff can approve again with a correction.
   */
  const approve = async (
    id: string,
    input: ApproveUomRequestInput,
    reviewerMembershipId: string,
  ): Promise<{ request: UomRequest; uom: Uom }> => {
    const request = await load(id);
    const name = input.name ?? request.name;

    const decision = await withConflict(() =>
      repo.approve(
        id,
        {
          code: uomCodeOf(name),
          name,
          symbol: input.symbol ?? request.symbol,
          category: input.category ?? request.category,
          description: input.description,
          createdByMembershipId: reviewerMembershipId,
        },
        reviewerMembershipId,
      ),
    );
    assertDecided(decision);

    // `decided` from approve always carries the unit; the guard keeps the type honest.
    if (!decision.uom) throw createError(500, 'Approved request created no unit');
    return { request: toUomRequest(await load(id)), uom: toUom(decision.uom) };
  };

  /** Reject (platform), with the reason the org is shown. */
  const reject = async (
    id: string,
    reason: string,
    reviewerMembershipId: string,
  ): Promise<UomRequest> => {
    await load(id);
    assertDecided(await repo.reject(id, reason, reviewerMembershipId));
    return toUomRequest(await load(id));
  };

  return { create, listForOrg, list, approve, reject };
};

export type UomRequestService = ReturnType<typeof createUomRequestService>;
