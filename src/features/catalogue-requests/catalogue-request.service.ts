import createError from 'http-errors';
import { isUuid } from '../../shared/helpers/helpers.js';
import { packagingCodeOf, packagingSymbolOf } from '../packaging/packaging.code.js';
import type { PackagingRepository } from '../packaging/packaging.repository.js';
import { withPackagingConflict } from '../packaging/packaging.service.js';
import { toPackaging } from '../packaging/packaging.dto.js';
import { uomCodeOf } from '../uom/uom.code.js';
import { toUom } from '../uom/uom.dto.js';
import type { UomRepository } from '../uom/uom.repository.js';
import { withUomConflict } from '../uom/uom.service.js';
import { toCatalogueRequest } from './catalogue-request.dto.js';
import { isPendingRequestClash } from './catalogue-request.repository.js';
import type {
  CatalogueRequestDecision,
  CatalogueRequestRepository,
  CatalogueRequestWithNames,
} from './catalogue-request.repository.js';
import type {
  ApproveCatalogueRequestInput,
  CreateCatalogueRequestInput,
  ListCatalogueRequestsQuery,
} from './catalogue-request.schema.js';
import type {
  CatalogueRequest,
  CatalogueRequestApproval,
  CatalogueRequestList,
} from './catalogue-request.types.js';

/**
 * Business logic for catalogue requests — the one way an organization adds to a list only the
 * platform writes, for either catalogue.
 *
 * The org side asks and reads its own requests; the platform side reads every org's and decides. A
 * decision is final: `approved` creates the entry in the list the request names, `rejected` carries
 * the reason the org sees, and neither can be decided twice (the repository re-checks under a row
 * lock).
 *
 * One service for both kinds, because every rule here is the same for both — who may ask, what a
 * duplicate means, how a decision is recorded. Only two things differ, and both live in one branch
 * each: a unit carries a category, and each kind is created in its own list.
 */
export const createCatalogueRequestService = (deps: {
  repo: CatalogueRequestRepository;
  uomRepo: UomRepository;
  packagingRepo: PackagingRepository;
}) => {
  const { repo, uomRepo, packagingRepo } = deps;

  /** One request, or a 404. A malformed id is a 404 too — it names no request either way. */
  const load = async (id: string, orgId?: string): Promise<CatalogueRequestWithNames> => {
    const row = isUuid(id) ? await repo.findById(id, orgId) : undefined;
    if (!row) {
      throw createError(404, 'Catalogue request not found', {
        code: 'CATALOGUE_REQUEST_NOT_FOUND',
      });
    }
    return row;
  };

  /** A decision that found the request already decided, or gone, answered the same way. */
  const assertDecided = (decision: CatalogueRequestDecision): void => {
    if (decision.outcome === 'not_found') {
      throw createError(404, 'Catalogue request not found', {
        code: 'CATALOGUE_REQUEST_NOT_FOUND',
      });
    }
    if (decision.outcome === 'not_pending') {
      throw createError(409, `This request has already been ${decision.status}`, {
        code: 'CATALOGUE_REQUEST_NOT_PENDING',
        details: { status: decision.status },
      });
    }
  };

  /**
   * File a request (org). Refused up front when the list already has the entry — by name, or by the
   * symbol it would print — because staff could only turn it down, and the org is better served by
   * being pointed at what it can already pick. The existing entry may be DISABLED; the details say
   * so, since then the answer is to ask for it back rather than for a new one.
   */
  const create = async (
    input: CreateCatalogueRequestInput,
    ctx: { orgId: string; membershipId: string },
  ): Promise<CatalogueRequest> => {
    // A packaging prints its name lower-cased unless one is given; a unit always states its own.
    const symbol =
      input.kind === 'uom'
        ? input.symbol
        : (input.symbol ?? packagingSymbolOf(input.name));

    const existing =
      input.kind === 'uom'
        ? await uomRepo.findClash(input.name, symbol)
        : await packagingRepo.findClash(input.name, symbol);

    if (existing) {
      const label = input.kind === 'uom' ? 'unit' : 'packaging';
      throw createError(409, `The ${label} ${existing.name} already exists`, {
        code: input.kind === 'uom' ? 'UOM_ALREADY_EXISTS' : 'PACKAGING_ALREADY_EXISTS',
        details: { existing: { code: existing.code, status: existing.status } },
      });
    }

    let created;
    try {
      created = await repo.create({
        kind: input.kind,
        orgId: ctx.orgId,
        requestedByMembershipId: ctx.membershipId,
        name: input.name,
        symbol,
        // The table's CHECK insists a unit request has one and a packaging request has none.
        category: input.kind === 'uom' ? input.category : null,
        reason: input.reason ?? null,
      });
    } catch (err) {
      if (!isPendingRequestClash(err)) throw err;
      throw createError(409, 'A request for this is already waiting for a decision', {
        code: 'CATALOGUE_REQUEST_PENDING',
      });
    }

    return toCatalogueRequest(await load(created.id));
  };

  /** The org's own requests, pending first. */
  const listForOrg = async (
    orgId: string,
    query: ListCatalogueRequestsQuery,
  ): Promise<CatalogueRequestList> => {
    const { rows, total } = await repo.list({ orgId, ...query });
    return {
      requests: rows.map(toCatalogueRequest),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /** The platform's queue across every org and both catalogues. */
  const list = async (
    query: ListCatalogueRequestsQuery,
  ): Promise<CatalogueRequestList> => {
    const { rows, total } = await repo.list(query);
    return {
      requests: rows.map(toCatalogueRequest),
      pagination: { total, limit: query.limit, offset: query.offset },
    };
  };

  /**
   * Approve (platform): create the entry — as asked, or with the corrections staff send — and link
   * it to the request. A name or symbol taken since the request was filed is the same 409 a direct
   * create gets, and the request stays pending so staff can approve again with a correction.
   */
  const approve = async (
    id: string,
    input: ApproveCatalogueRequestInput,
    reviewerMembershipId: string,
  ): Promise<CatalogueRequestApproval> => {
    const request = await load(id);
    const name = input.name ?? request.name;
    const symbol = input.symbol ?? request.symbol;

    const approveUom = async () => {
      // A unit request always carries a category — the table's CHECK refuses one without. Said
      // plainly rather than asserted away: a null reaching the insert would surface as a
      // constraint violation nobody can read.
      const category = input.category ?? request.category;
      if (!category) {
        throw createError(500, 'A unit request without a category cannot be approved');
      }

      return withUomConflict(() =>
        repo.approve(
          id,
          {
            kind: 'uom',
            values: {
              code: uomCodeOf(name),
              name,
              symbol,
              category,
              description: input.description,
              createdByMembershipId: reviewerMembershipId,
            },
          },
          reviewerMembershipId,
        ),
      );
    };

    const approvePackaging = async () => {
      if (input.category) {
        // Not silently ignored: a packaging measures nothing, and accepting the field would leave
        // staff believing they had recorded something.
        throw createError(400, 'A packaging has no category', {
          code: 'CATALOGUE_REQUEST_CATEGORY_NOT_ALLOWED',
        });
      }

      return withPackagingConflict(() =>
        repo.approve(
          id,
          {
            kind: 'packaging',
            values: {
              code: packagingCodeOf(name),
              name,
              symbol,
              description: input.description,
              createdByMembershipId: reviewerMembershipId,
            },
          },
          reviewerMembershipId,
        ),
      );
    };

    const decision =
      request.kind === 'uom' ? await approveUom() : await approvePackaging();

    assertDecided(decision);

    // `decided` always carries the entry for the kind approved; the guard keeps the type honest.
    if (!decision.uom && !decision.packaging) {
      throw createError(500, 'Approved request created nothing');
    }

    return {
      request: toCatalogueRequest(await load(id)),
      uom: decision.uom ? toUom(decision.uom) : null,
      packaging: decision.packaging ? toPackaging(decision.packaging) : null,
    };
  };

  /** Reject (platform), with the reason the org is shown. */
  const reject = async (
    id: string,
    reason: string,
    reviewerMembershipId: string,
  ): Promise<CatalogueRequest> => {
    await load(id);
    assertDecided(await repo.reject(id, reason, reviewerMembershipId));
    return toCatalogueRequest(await load(id));
  };

  return { create, listForOrg, list, approve, reject };
};

export type CatalogueRequestService = ReturnType<typeof createCatalogueRequestService>;
