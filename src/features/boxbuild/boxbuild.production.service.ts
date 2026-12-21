import createError from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type { BoxBuildProductionRow, PoPiAgreementRow } from '../../db/schema/index.js';
import {
  BOX_BUILD_LINE_KINDS,
  type BoxBuildDashboardPhase,
  type PoPiStatus,
} from '../../shared/constants/constants.js';
import type { OrderRepository } from '../payments/payment.order.repository.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { RfqService } from '../rfq/rfq.service.js';
import {
  compareRework,
  isSuppliedByCustomer,
  toBatchStation,
  toDashboardMedia,
  toDashboardMilestone,
  toDashboardProject,
  toDashboardQuote,
  toDashboardRework,
  toDashboardUnit,
  toUnitStation,
} from './boxbuild.production.dto.js';
import {
  deriveActivePhase,
  deriveDashboardPhase,
  generateSerials,
  isBatchStage,
  isProductionComplete,
  isTicketClosed,
  isUnitStage,
  runOutcome,
  runRefusal,
  storedPhaseAfterWrite,
  ticketOutcome,
  unitStationView,
  type PhaseFacts,
} from './boxbuild.production.flow.js';
import {
  createBoxBuildProductionRepository,
  isSerialClash,
  type BoxBuildProductionRepository,
  type ProductionHeaderPatch,
  type ReworkTicketPatch,
} from './boxbuild.production.repository.js';
import {
  PRODUCTION_ACTIONS,
  type AttachMediaInput,
  type BoxBuildAction,
  type BoxBuildDashboard,
  type RecordRunInput,
  type RegisterUnitsInput,
  type StageNoteInput,
  type StageStatusInput,
  type UpdateProductionInput,
  type UpdateReworkInput,
  type VendorProduction,
} from './boxbuild.production.schema.js';
import type { BoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';
import type { BoxBuildProjectRow, BoxBuildRepository } from './boxbuild.repository.js';
import type { BoxBuildReviewsRepository } from './boxbuild.reviews.repository.js';
import { sectionsInScope } from './boxbuild.scope.js';

/** The agreement states in which a vendor has committed to build: it accepted the PO. Before
 *  that the customer has only asked; a rejected or cancelled agreement is no commitment at all. */
const COMMITTED_STATUSES: readonly PoPiStatus[] = [
  'po_accepted',
  'pi_issued',
  'pi_accepted',
];

/** Production opens on the first rupee: the vendor is not asked to build unpaid, and is not
 *  asked to wait for the last installment either — milestones are paid as the build goes. */
const PAID_STATUSES: readonly string[] = ['partially_paid', 'paid'];

const BLOCKING_REVIEW_STATUSES: readonly string[] = ['changes_requested', 'rejected'];

export const isCommittedAgreement = (
  agreement: PoPiAgreementRow | undefined,
): agreement is PoPiAgreementRow =>
  agreement !== undefined && COMMITTED_STATUSES.includes(agreement.status);

const isCommitted = isCommittedAgreement;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The vendor-side request every production handler is about. */
export interface VendorProductionCtx {
  projectId: string;
  vendorOrgId: string;
  membershipId: string;
}

/**
 * The dashboard phase of many box build projects at once — what the project detail and the
 * projects list carry beside the stored phase. A reader of its own so those two features take
 * only this, not the production service and every repository behind it.
 */
export const createBoxBuildPhaseReader = (
  repo: Pick<BoxBuildProductionRepository, 'listPhaseFacts'>,
) => {
  /** The phase, and whether production has started or the project was closed as built
   *  offline — either of which locks the customer's project. */
  const statesOf = async (
    orgId: string,
    projectIds: readonly string[],
  ): Promise<Map<string, BoxBuildProjectState>> => {
    const facts = await repo.listPhaseFacts(orgId, projectIds);
    return new Map(
      [...facts].map(([id, f]) => [
        id,
        {
          dashboardPhase: deriveDashboardPhase(f),
          isProductionLocked: f.productionStarted || f.executedOffline,
        },
      ]),
    );
  };

  const stateOf = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProjectState> =>
    (await statesOf(orgId, [projectId])).get(projectId) ?? {
      dashboardPhase: 'PROJECT_CREATED',
      isProductionLocked: false,
    };

  const phasesOf = async (
    orgId: string,
    projectIds: readonly string[],
  ): Promise<Map<string, BoxBuildDashboardPhase>> =>
    new Map(
      [...(await statesOf(orgId, projectIds))].map(([id, s]) => [id, s.dashboardPhase]),
    );

  const phaseOf = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildDashboardPhase> => (await stateOf(orgId, projectId)).dashboardPhase;

  /**
   * Once production has started the customer's project is read-only, except for paying: every
   * customer write on it asks this first. A project that is not the org's reads as unlocked, so
   * the caller's own 404 still decides.
   */
  const assertNotInProduction = async (
    orgId: string,
    projectId: string,
  ): Promise<void> => {
    if ((await stateOf(orgId, projectId)).isProductionLocked) {
      throw createError(
        409,
        'Production has started on this project; it can no longer be changed',
        { code: 'BOXBUILD_IN_PRODUCTION' },
      );
    }
  };

  return { phaseOf, phasesOf, stateOf, statesOf, assertNotInProduction };
};

export interface BoxBuildProjectState {
  dashboardPhase: BoxBuildDashboardPhase;
  isProductionLocked: boolean;
}

export type BoxBuildPhaseReader = ReturnType<typeof createBoxBuildPhaseReader>;

/**
 * Box build production: the customer's dashboard and the committed vendor's shop-floor writes.
 * Functions + DI.
 *
 * Both sides read the same rows through `buildDashboard`, so what the vendor records is exactly
 * what the customer sees. The vendor reaches a project through `rfq.resolveInvitedVendor` (404
 * never shared, 403 access revoked) and may write only as the COMMITTED vendor of a PAID order.
 *
 * Every write is one transaction that locks the production header first, runs its rule, then
 * re-derives the stored phase from what the transaction can see — so two writes cannot both pass
 * the unit limit, and the phase never trails the units that decide it.
 */
export const createBoxBuildProductionService = (deps: {
  db: DbClient;
  repo: BoxBuildProductionRepository;
  boxbuild: Pick<
    BoxBuildRepository,
    'findById' | 'listSections' | 'listEffectiveSections'
  >;
  quotes: Pick<
    BoxBuildQuotesRepository,
    'findAcceptedOffer' | 'listForwardedOffers' | 'listLinesByOfferIds'
  >;
  reviews: Pick<BoxBuildReviewsRepository, 'listByProject'>;
  poPi: Pick<PoPiRepository, 'findActiveByProject' | 'findActiveByProjectVendor'>;
  orders: Pick<OrderRepository, 'findActiveByProjectSeller'>;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  presign: (key: string) => Promise<string>;
  log: Logger;
}) => {
  const { db, repo, boxbuild, quotes, reviews, poPi, orders, rfq, presign, log } = deps;

  const loadProject = async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildProjectRow> => {
    const project = await boxbuild.findById(orgId, projectId);
    if (!project) throw createError(404, 'Box build project not found');
    return project;
  };

  const phaseFactsOf = async (
    r: Pick<BoxBuildProductionRepository, 'listPhaseFacts'>,
    orgId: string,
    projectId: string,
  ): Promise<PhaseFacts> => {
    const facts = (await r.listPhaseFacts(orgId, [projectId])).get(projectId);
    // The project was loaded before this is asked, so a miss is a project deleted mid-request.
    if (!facts) throw createError(404, 'Box build project not found');
    return facts;
  };

  // ── The dashboard ─────────────────────────────────────────────────────────

  /** What the customer still has to do, worked out from the features that own each step. */
  const customerActions = (input: {
    blockingReviews: number;
    forwardedCount: number;
    quoteAccepted: boolean;
    agreement: PoPiAgreementRow | undefined;
    dueInstallments: number;
    orderUnpaid: boolean;
  }): BoxBuildAction[] => {
    const actions: BoxBuildAction[] = [];
    if (input.blockingReviews > 0) {
      actions.push({
        id: 'reviews-changes-requested',
        title: 'Vendors asked for changes',
        description: `${plural(input.blockingReviews, 'section review')} need${input.blockingReviews === 1 ? 's' : ''} an updated spec before quoting can go on.`,
        ctaLabel: 'Open reviews',
        tab: 'reviews',
        isBlocking: true,
      });
    }
    if (input.forwardedCount > 0 && !input.quoteAccepted) {
      actions.push({
        id: 'quotes-awaiting-acceptance',
        title: 'Quotes ready to compare',
        description: `${plural(input.forwardedCount, 'vendor quote')} forwarded. Accept one to move to the purchase order.`,
        ctaLabel: 'Compare quotes',
        tab: 'quotes',
        isBlocking: true,
      });
    }
    if (input.agreement?.status === 'pi_issued') {
      actions.push({
        id: 'po-pi-review-pi',
        title: 'Proforma invoice to review',
        description:
          'The vendor has issued a proforma invoice against your purchase order.',
        ctaLabel: 'Review PI',
        tab: 'po-pi',
        isBlocking: true,
      });
    }
    if (input.dueInstallments > 0) {
      actions.push({
        id: 'cost-installment-due',
        title: 'Payment due',
        description: `${plural(input.dueInstallments, 'installment')} awaiting payment.`,
        ctaLabel: 'Pay now',
        tab: 'cost',
        // Unpaid holds production shut; a later milestone falling due does not stop the build.
        isBlocking: input.orderUnpaid,
      });
    }
    return actions;
  };

  /**
   * The one dashboard, for either side. `vendorOrgId` is the committed vendor, or null when none
   * has committed: it decides whose copy of each section the stations describe, and which order
   * the milestones come from.
   */
  const buildDashboard = async (
    customerOrgId: string,
    project: BoxBuildProjectRow,
    vendorOrgId: string | null,
    agreement: PoPiAgreementRow | undefined,
  ): Promise<BoxBuildDashboard> => {
    const projectId = project.id;
    const [
      production,
      stageRows,
      units,
      runs,
      tickets,
      mediaRows,
      sections,
      acceptedOffer,
      forwarded,
      acceptedAt,
      reviewRows,
      order,
      facts,
    ] = await Promise.all([
      repo.findProduction(customerOrgId, projectId),
      repo.listStages(customerOrgId, projectId),
      repo.listUnits(customerOrgId, projectId),
      repo.listRuns(customerOrgId, projectId),
      repo.listTickets(customerOrgId, projectId),
      repo.listMedia(customerOrgId, projectId),
      vendorOrgId
        ? boxbuild.listEffectiveSections(customerOrgId, projectId, vendorOrgId)
        : boxbuild.listSections(customerOrgId, projectId),
      quotes.findAcceptedOffer(customerOrgId, projectId),
      quotes.listForwardedOffers(customerOrgId, projectId),
      repo.findQuoteAcceptedAt(customerOrgId, projectId),
      reviews.listByProject(customerOrgId, projectId),
      vendorOrgId
        ? orders.findActiveByProjectSeller(customerOrgId, projectId, vendorOrgId)
        : Promise.resolve(undefined),
      phaseFactsOf(repo, customerOrgId, projectId),
    ]);

    const [lines, installments, mediaUrls, vendorName] = await Promise.all([
      acceptedOffer
        ? quotes.listLinesByOfferIds([acceptedOffer.id])
        : Promise.resolve([]),
      order ? repo.listInstallmentsWithPaidAt(order.id) : Promise.resolve([]),
      Promise.all(mediaRows.map((m) => presign(m.fileKey))),
      vendorOrgId
        ? (forwarded.find((f) => f.quotedByOrgId === vendorOrgId)?.orgName ??
          repo.findOrgName(vendorOrgId))
        : Promise.resolve(undefined),
    ]);

    const media = mediaRows.map((row, i) => toDashboardMedia(row, mediaUrls[i]));
    const serialOf = new Map(units.map((u) => [u.id, u.serialNumber]));

    // A sourcing project has a station only for the stages it bought: the rest are not being
    // built by anyone here, and showing them NOT_STARTED would read as work that is late.
    const stations = sectionsInScope(project).map((key) => {
      const specs = sections.filter((s) => s.section === key);
      if (isBatchStage(key)) {
        return toBatchStation({
          key,
          row: stageRows.find((s) => s.stage === key),
          specs,
          totalUnits: project.totalUnits,
        });
      }
      return toUnitStation({
        key,
        view: unitStationView(key, {
          totalUnits: project.totalUnits,
          units,
          runs,
          tickets,
        }),
        note: null,
        specs,
        totalUnits: project.totalUnits,
      });
    });

    const lineOrder = (kind: string) =>
      (BOX_BUILD_LINE_KINDS as readonly string[]).indexOf(kind);
    const quote = acceptedOffer
      ? toDashboardQuote({
          offer: acceptedOffer,
          vendorName:
            forwarded.find((f) => f.id === acceptedOffer.id)?.orgName ??
            (await repo.findOrgName(acceptedOffer.quotedByOrgId)) ??
            '',
          lines: [...lines].sort((a, b) => lineOrder(a.lineKind) - lineOrder(b.lineKind)),
          acceptedAt,
        })
      : null;

    const milestones = order
      ? installments.map((row) => toDashboardMilestone(row, order.currency))
      : [];

    return {
      project: toDashboardProject({
        project,
        production,
        dashboardPhase: deriveDashboardPhase(facts),
        vendorOrg: vendorOrgId ? { id: vendorOrgId, name: vendorName ?? '' } : null,
        acceptedCurrency: acceptedOffer?.currency ?? null,
        executedOffline: facts.executedOffline,
      }),
      stations,
      actions: customerActions({
        blockingReviews: reviewRows.filter((r) =>
          BLOCKING_REVIEW_STATUSES.includes(r.status),
        ).length,
        forwardedCount: forwarded.length,
        quoteAccepted: acceptedOffer !== undefined,
        agreement,
        dueInstallments: installments.filter((i) => i.status === 'awaiting_payment')
          .length,
        orderUnpaid: order !== undefined && !PAID_STATUSES.includes(order.paymentStatus),
      }),
      units: units.map((unit) =>
        toDashboardUnit(
          unit,
          runs.filter((r) => r.unitId === unit.id),
        ),
      ),
      rework: tickets
        .map((ticket) =>
          toDashboardRework(
            ticket,
            serialOf.get(ticket.unitId) ?? '',
            media
              .filter((m) => m.reworkTicketId === ticket.id)
              .map((m) => ({ id: m.id, name: m.fileName, url: m.url })),
          ),
        )
        .sort(compareRework),
      media,
      quote,
      milestones,
    };
  };

  /** The customer's dashboard. The committed vendor is the one whose PO is past `po_issued`. */
  const getCustomerDashboard = async (
    customerOrgId: string,
    projectId: string,
  ): Promise<BoxBuildDashboard> => {
    const project = await loadProject(customerOrgId, projectId);
    const agreement = await poPi.findActiveByProject(projectId);
    const committed = isCommitted(agreement) ? agreement.vendorOrgId : null;
    return buildDashboard(customerOrgId, project, committed, agreement);
  };

  // ── The vendor side ───────────────────────────────────────────────────────

  interface VendorAccess {
    customerOrgId: string;
    project: BoxBuildProjectRow;
    agreement: PoPiAgreementRow | undefined;
    committed: boolean;
    paid: boolean;
  }

  const resolveAccess = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<VendorAccess> => {
    const customerOrgId = await rfq.resolveInvitedVendor(projectId, vendorOrgId);
    const project = await loadProject(customerOrgId, projectId);
    const agreement = await poPi.findActiveByProjectVendor(projectId, vendorOrgId);
    const committed = isCommitted(agreement);
    const order = committed
      ? await orders.findActiveByProjectSeller(customerOrgId, projectId, vendorOrgId)
      : undefined;
    const paid = order !== undefined && PAID_STATUSES.includes(order.paymentStatus);
    return { customerOrgId, project, agreement, committed, paid };
  };

  const getVendorProduction = async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<VendorProduction> => {
    const access = await resolveAccess(projectId, vendorOrgId);
    if (!access.committed) {
      return {
        productionOpen: false,
        blockedReason: 'NOT_COMMITTED_VENDOR',
        allowedActions: [],
        dashboard: null,
      };
    }
    const dashboard = await buildDashboard(
      access.customerOrgId,
      access.project,
      vendorOrgId,
      access.agreement,
    );
    // A project closed as built offline takes no production writes (see `write`), so none is
    // offered, whatever the payment.
    const facts = await phaseFactsOf(repo, access.customerOrgId, access.project.id);
    if (facts.executedOffline) {
      return {
        productionOpen: false,
        blockedReason: 'EXECUTED_OFFLINE',
        allowedActions: [],
        dashboard,
      };
    }
    return {
      productionOpen: access.paid,
      blockedReason: access.paid ? null : 'NOT_PAID',
      allowedActions: access.paid ? [...PRODUCTION_ACTIONS] : [],
      dashboard,
    };
  };

  interface WriteScope {
    repo: BoxBuildProductionRepository;
    production: BoxBuildProductionRow;
    customerOrgId: string;
    project: BoxBuildProjectRow;
    now: Date;
  }

  /**
   * Run one production write: gate it, lock the header, apply `apply`, sync the phase, commit —
   * then read the whole production back, which is what every write returns.
   */
  const write = async (
    ctx: VendorProductionCtx,
    action: string,
    apply: (scope: WriteScope) => Promise<void>,
    opts: { allowWhileOnHold?: boolean } = {},
  ): Promise<VendorProduction> => {
    const access = await resolveAccess(ctx.projectId, ctx.vendorOrgId);
    if (!access.committed) {
      throw createError(403, 'Only the committed vendor can record production', {
        code: 'BOXBUILD_NOT_COMMITTED_VENDOR',
      });
    }
    if (!access.paid) {
      throw createError(409, 'Production opens once the order is paid', {
        code: 'BOXBUILD_PRODUCTION_NOT_PAID',
      });
    }
    const { customerOrgId, project } = access;

    await db.transaction(async (tx) => {
      const txRepo = createBoxBuildProductionRepository(tx);
      // Under the phase lock an offline closure also takes, so the two cannot interleave. A
      // project closed as built offline records no production here: the closure is its end.
      await txRepo.lockProjectPhase(project.id);
      if ((await phaseFactsOf(txRepo, customerOrgId, project.id)).executedOffline) {
        throw createError(409, 'This project was closed as built outside the platform', {
          code: 'BOXBUILD_EXECUTED_OFFLINE',
        });
      }
      const production = await txRepo.lockProduction({
        orgId: customerOrgId,
        projectId: project.id,
        vendorOrgId: ctx.vendorOrgId,
      });
      if (production.isOnHold && !opts.allowWhileOnHold) {
        throw createError(409, 'Production is on hold. Resume it before recording work', {
          code: 'BOXBUILD_PRODUCTION_ON_HOLD',
        });
      }

      const now = new Date();
      await apply({ repo: txRepo, production, customerOrgId, project, now });

      // The phase follows the units, re-read inside the lock so it sees this write's own rows.
      // Nothing moves before production has started: a header or media write on an unstarted
      // project leaves the quote-stage phase alone.
      const facts = await phaseFactsOf(txRepo, customerOrgId, project.id);
      if (!facts.productionStarted && facts.unitCount === 0) return;
      const stored = storedPhaseAfterWrite(facts);
      if (facts.storedPhase !== stored) {
        await txRepo.setProjectPhase(customerOrgId, project.id, stored);
      }
      const current = await txRepo.findProduction(customerOrgId, project.id);
      const complete = isProductionComplete(facts);
      if (current && complete !== (current.completedAt !== null)) {
        await txRepo.updateProduction(current.id, { completedAt: complete ? now : null });
      }
    });

    log.info(
      { projectId: ctx.projectId, vendorOrgId: ctx.vendorOrgId, action },
      'box build production write',
    );
    return getVendorProduction(ctx.projectId, ctx.vendorOrgId);
  };

  /** Production starts with its first stage or its first unit, whichever comes first. */
  const markStarted = async (scope: WriteScope): Promise<void> => {
    if (scope.production.startedAt) return;
    await scope.repo.updateProduction(scope.production.id, { startedAt: scope.now });
  };

  const updateProduction = (ctx: VendorProductionCtx, input: UpdateProductionInput) =>
    write(
      ctx,
      'update_header',
      async (scope) => {
        const patch: ProductionHeaderPatch = {};
        if (input.priority !== undefined) patch.priority = input.priority;
        if (input.targetDeliveryDate !== undefined) {
          patch.targetDeliveryDate = input.targetDeliveryDate;
        }
        if (input.projectManager !== undefined) {
          patch.projectManagerName = input.projectManager?.name ?? null;
          patch.projectManagerRole = input.projectManager?.role ?? null;
        }
        if (input.hold === null) {
          patch.isOnHold = false;
          patch.holdReason = null;
          patch.heldFromPhase = null;
        } else if (input.hold !== undefined) {
          patch.isOnHold = true;
          patch.holdReason = input.hold.reason;
          // Recorded once, at the start of the hold: re-holding with a new reason must not
          // replace what was interrupted with the hold itself.
          if (!scope.production.isOnHold) {
            const facts = await phaseFactsOf(
              scope.repo,
              scope.customerOrgId,
              scope.project.id,
            );
            patch.heldFromPhase = deriveActivePhase(facts);
          }
        }
        await scope.repo.updateProduction(scope.production.id, patch);
      },
      { allowWhileOnHold: input.hold === null },
    );

  const assertBatchStage = (stage: string): void => {
    if (!isBatchStage(stage)) {
      throw createError(
        400,
        `"${stage}" is not a batch stage. Unit stages move by recording runs against units`,
        { code: 'BOXBUILD_NOT_BATCH_STAGE' },
      );
    }
  };

  const startStage = (ctx: VendorProductionCtx, stage: string, input: StageNoteInput) => {
    assertBatchStage(stage);
    return write(ctx, 'start_stage', async (scope) => {
      await scope.repo.startStage({
        orgId: scope.customerOrgId,
        projectId: scope.project.id,
        stage,
        note: input.note ?? null,
        at: scope.now,
      });
      await markStarted(scope);
    });
  };

  const completeStage = (
    ctx: VendorProductionCtx,
    stage: string,
    input: StageNoteInput,
  ) => {
    assertBatchStage(stage);
    return write(ctx, 'complete_stage', async (scope) => {
      const row = await scope.repo.findStage(
        scope.customerOrgId,
        scope.project.id,
        stage,
      );
      if (!row || row.status !== 'IN_PROGRESS') {
        throw createError(409, `Stage "${stage}" is not in progress`, {
          code: 'BOXBUILD_STAGE_NOT_STARTED',
        });
      }
      await scope.repo.completeStage(row.id, input.note ?? null, scope.now);
    });
  };

  /**
   * Set a batch stage's status directly — the vendor's "add update". A stage the customer
   * supplies is not the vendor's to report on, judged by the same effective spec the station's
   * `isSuppliedByCustomer` shows.
   */
  const setStageStatus = (
    ctx: VendorProductionCtx,
    stage: string,
    input: StageStatusInput,
  ) => {
    assertBatchStage(stage);
    return write(ctx, 'set_stage_status', async (scope) => {
      const specs = (
        await boxbuild.listEffectiveSections(
          scope.customerOrgId,
          scope.project.id,
          ctx.vendorOrgId,
        )
      ).filter((s) => s.section === stage);
      if (isSuppliedByCustomer(specs)) {
        throw createError(
          409,
          `The customer supplies "${stage}", so it has no production status to set`,
          { code: 'BOXBUILD_STAGE_CUSTOMER_SUPPLIED' },
        );
      }
      await scope.repo.setStageStatus({
        orgId: scope.customerOrgId,
        projectId: scope.project.id,
        stage,
        status: input.status,
        note: input.note ?? null,
        at: scope.now,
      });
      if (input.status !== 'NOT_STARTED') await markStarted(scope);
    });
  };

  const registerUnits = (ctx: VendorProductionCtx, input: RegisterUnitsInput) =>
    write(ctx, 'register_units', async (scope) => {
      const existing = await scope.repo.listUnits(scope.customerOrgId, scope.project.id);
      const existingSerials = existing.map((u) => u.serialNumber);
      const serialNumbers =
        'serialNumbers' in input
          ? input.serialNumbers
          : generateSerials(input.prefix, input.count, existingSerials);

      const total = existing.length + serialNumbers.length;
      if (total > scope.project.totalUnits) {
        throw createError(
          409,
          `This batch is ${scope.project.totalUnits} units; ${existing.length} are registered, so ${scope.project.totalUnits - existing.length} more can be`,
          { code: 'BOXBUILD_UNIT_LIMIT' },
        );
      }

      const taken = new Set(existingSerials);
      const clash = serialNumbers.find((s) => taken.has(s));
      if (clash) {
        throw createError(409, `Serial number "${clash}" is already registered`, {
          code: 'BOXBUILD_SERIAL_TAKEN',
        });
      }

      try {
        await scope.repo.insertUnits({
          orgId: scope.customerOrgId,
          projectId: scope.project.id,
          serialNumbers,
          at: scope.now,
        });
      } catch (err) {
        if (isSerialClash(err)) {
          throw createError(409, 'A serial number is already registered', {
            code: 'BOXBUILD_SERIAL_TAKEN',
          });
        }
        throw err;
      }
      await markStarted(scope);
    });

  /** One run, and — on a FAIL — the rework ticket it opens, in the same transaction. */
  const recordRun = (ctx: VendorProductionCtx, unitId: string, input: RecordRunInput) => {
    const { stage } = input;
    if (!isUnitStage(stage)) {
      throw createError(
        400,
        `"${stage}" is not a unit stage. Batch stages are started and completed`,
        {
          code: 'BOXBUILD_NOT_UNIT_STAGE',
        },
      );
    }
    return write(ctx, 'record_run', async (scope) => {
      const unit = await scope.repo.findUnit(
        scope.customerOrgId,
        scope.project.id,
        unitId,
      );
      if (!unit) throw createError(404, 'Unit not found');

      const refusal = runRefusal(unit, stage);
      if (refusal === 'BOXBUILD_UNIT_NOT_WORKABLE') {
        throw createError(
          409,
          `Unit ${unit.serialNumber} is ${unit.status} and cannot be tested`,
          {
            code: refusal,
          },
        );
      }
      if (refusal === 'BOXBUILD_UNIT_WRONG_STAGE') {
        throw createError(
          409,
          `Unit ${unit.serialNumber} is at ${unit.currentStage}, not ${stage}`,
          {
            code: refusal,
          },
        );
      }

      const outcome = runOutcome(stage, input.verdict);
      await scope.repo.insertRun({
        unitId: unit.id,
        orgId: scope.customerOrgId,
        projectId: scope.project.id,
        stage,
        verdict: input.verdict,
        measurements: input.measurements ?? [],
        note: input.note ?? null,
        membershipId: ctx.membershipId,
        at: scope.now,
      });
      await scope.repo.updateUnit(unit.id, outcome.unit);
      // The schema refuses a FAIL without a defect; checked again because the ticket's columns
      // are not nullable, and a FAIL that silently opened no ticket would strand the unit.
      if (outcome.ticket && input.defect) {
        await scope.repo.insertTicket({
          unitId: unit.id,
          orgId: scope.customerOrgId,
          projectId: scope.project.id,
          station: outcome.ticket.station,
          stage: outcome.ticket.stage,
          defectCategory: input.defect.defectCategory,
          severity: input.defect.severity,
          issueDescription: input.defect.issueDescription,
          at: scope.now,
        });
      } else if (outcome.ticket) {
        throw createError(400, 'defect is required when the verdict is FAIL');
      }
    });
  };

  /** A ticket edit, and — on RESOLVED or SCRAPPED — its unit's move, in the same transaction. */
  const updateRework = (
    ctx: VendorProductionCtx,
    ticketId: string,
    input: UpdateReworkInput,
  ) =>
    write(ctx, 'update_rework', async (scope) => {
      const ticket = await scope.repo.findTicket(
        scope.customerOrgId,
        scope.project.id,
        ticketId,
      );
      if (!ticket) throw createError(404, 'Rework ticket not found');
      if (input.status !== undefined && isTicketClosed(ticket.status)) {
        throw createError(409, `This ticket is already ${ticket.status}`, {
          code: 'BOXBUILD_REWORK_CLOSED',
        });
      }

      const { status, ...fields } = input;
      const patch: ReworkTicketPatch = { ...fields };
      if (status !== undefined) {
        const outcome = ticketOutcome(status);
        patch.status = status;
        if (outcome.closes) patch.resolvedAt = scope.now;
        if (outcome.unit) await scope.repo.updateUnit(ticket.unitId, outcome.unit);
      }
      await scope.repo.updateTicket(ticket.id, patch);
    });

  const attachMedia = (ctx: VendorProductionCtx, input: AttachMediaInput) =>
    write(ctx, 'attach_media', async (scope) => {
      const document = await scope.repo.findVendorMediaDocument(
        ctx.vendorOrgId,
        input.documentId,
      );
      if (!document) {
        throw createError(
          404,
          'Upload not found. Upload the file as boxbuild-production-media first',
          {
            code: 'BOXBUILD_MEDIA_DOCUMENT_NOT_FOUND',
          },
        );
      }
      if (input.reworkTicketId) {
        const ticket = await scope.repo.findTicket(
          scope.customerOrgId,
          scope.project.id,
          input.reworkTicketId,
        );
        if (!ticket) throw createError(404, 'Rework ticket not found');
      }
      await scope.repo.insertMedia({
        orgId: scope.customerOrgId,
        projectId: scope.project.id,
        stage: input.stage,
        reworkTicketId: input.reworkTicketId ?? null,
        documentId: document.id,
        kind: input.kind,
        caption: input.caption ?? '',
        membershipId: ctx.membershipId,
      });
    });

  /** Takes the media off the project. The uploaded document stays the vendor's. */
  const deleteMedia = (ctx: VendorProductionCtx, mediaId: string) =>
    write(ctx, 'delete_media', async (scope) => {
      const media = await scope.repo.findMedia(
        scope.customerOrgId,
        scope.project.id,
        mediaId,
      );
      if (!media) throw createError(404, 'Media not found');
      await scope.repo.deleteMedia(media.id);
    });

  return {
    getCustomerDashboard,
    getVendorProduction,
    updateProduction,
    startStage,
    completeStage,
    setStageStatus,
    registerUnits,
    recordRun,
    updateRework,
    attachMedia,
    deleteMedia,
  };
};

export type BoxBuildProductionService = ReturnType<
  typeof createBoxBuildProductionService
>;
