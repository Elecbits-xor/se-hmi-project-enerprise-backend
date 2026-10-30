import createError, { isHttpError } from 'http-errors';
import type { Logger } from 'pino';
import type { DbClient } from '../../db/client.js';
import type {
  BoxBuildClientTerms,
  BoxBuildCostingSheetRow,
  CostingCheckRecord,
} from '../../db/schema/index.js';
import {
  BOX_BUILD_COSTING_MANUAL_CHECK_KEYS,
  MAX_BOX_BUILD_COSTING_SHEETS_PER_PROJECT,
  type BoxBuildCostingEventKind,
  type BoxBuildCostingManualCheckKey,
  type BoxBuildLineKind,
  type Currency,
  type RoleName,
} from '../../shared/constants/constants.js';
import { toDecimal } from '../../shared/helpers/money.js';
import type { FxService } from '../fx/index.js';
import type { RfqService } from '../rfq/rfq.service.js';
import { failedCheckKeys, runCostingChecks } from './boxbuild.costing.checks.js';
import {
  currencyFactorOf,
  handPricedLineKinds,
  priceSheetForClient,
  type ClientSheetPricing,
} from './boxbuild.costing.client.js';
import {
  toClientQuoteState,
  toClientTermsSheet,
  toCostingSheet,
  toCostingSheetListItem,
} from './boxbuild.costing.dto.js';
import {
  calculateCosting,
  COSTING_CATEGORY_KEYS,
  type CostingSheetData,
} from './boxbuild.costing.engine.js';
import {
  allowedFrom,
  isCostingDeletable,
  isCostingEditable,
  nextCostingStage,
  TRANSITION_EVENTS,
  type CostingTransition,
} from './boxbuild.costing.flow.js';
import {
  createBoxBuildCostingRepository,
  type BoxBuildCostingRepository,
  type NewCostingEvent,
} from './boxbuild.costing.repository.js';
import type {
  CheckCostingSheetInput,
  ClientQuotePreview,
  ClientQuotePreviewQuery,
  CostingSheet,
  CostingSheetList,
  CreateCostingSheetInput,
  ReopenCostingSheetInput,
  RunCostingChecksResponse,
  SendClientQuoteInput,
  SendClientQuoteResponse,
  UpdateCostingSheetInput,
} from './boxbuild.costing.schema.js';
import {
  COSTING_TEMPLATE_KEY,
  createCostingTemplateData,
} from './boxbuild.costing.template.js';
import {
  createBoxBuildQuotesRepository,
  type BoxBuildQuoteProject,
  type BoxBuildQuotesRepository,
} from './boxbuild.quotes.repository.js';
import { saveBoxBuildQuoteLineSchema } from './boxbuild.quotes.schema.js';
import {
  assertRequirementsSubmitted,
  resolveQuotingProject,
  type BoxBuildQuotesService,
} from './boxbuild.quotes.service.js';
import { lineKindsInScope } from './boxbuild.scope.js';

/** Who is acting on which project — what every costing call needs. */
export interface CostingActor {
  vendorOrgId: string;
  projectId: string;
  membershipId: string;
  role: RoleName;
  userName: string | null;
}

/** The quote paths a send reuses, built on the send's own transaction. */
export type CostingQuotePort = Pick<
  BoxBuildQuotesService,
  | 'createOfferAsVendor'
  | 'listOffersAsVendor'
  | 'saveLineAsVendor'
  | 'setForwardedOfferAsVendor'
  | 'updateOfferAsVendor'
>;

/** The unit a send writes its sub-lines in: one SKU unit is one piece. Codes are frozen at
 *  creation (see `global_uoms.code`), so this keeps resolving after a rename of "Pieces". */
const SUB_LINE_UOM_CODE = 'uom-pieces';

/** The longest sub-line label a quote line accepts (`boxbuildQuoteCostLineInputSchema`). */
const MAX_SUB_LINE_LABEL = 200;

const MANUAL_CHECK_LABELS: Record<BoxBuildCostingManualCheckKey, string> = {
  inputs: 'Inputs and rate card',
  bom: 'Costed BOM',
  pcb: 'Bare PCB calculator',
  conversion: 'Conversion stations',
  buildUp: 'Price build-up',
  nre: 'NRE',
  costDown: 'Cost-down proposals',
  openItems: 'Open items',
};

const sheetNotFound = () =>
  createError(404, 'Costing sheet not found', { code: 'BOXBUILD_COSTING_NOT_FOUND' });

/** A sheet's next `updated_at`. Never equal to the last one, even inside one millisecond, since a
 *  save that read the old value must not be able to present it again and win. */
const nextUpdatedAt = (previous: Date): Date =>
  new Date(Math.max(Date.now(), previous.getTime() + 1));

const subLineLabel = (
  sheet: Pick<BoxBuildCostingSheetRow, 'skuCode' | 'title'>,
): string => {
  const label = `${sheet.skuCode} - ${sheet.title}`;
  return label.length <= MAX_SUB_LINE_LABEL
    ? label
    : `${label.slice(0, MAX_SUB_LINE_LABEL - 1)}…`;
};

/** One sheet priced for the customer, in the order the caller listed them. */
type PricedSheet = { sheet: BoxBuildCostingSheetRow; pricing: ClientSheetPricing };

/**
 * Box build costing sheets: one SKU's quote workbook per sheet, the check that signs it off, and
 * "Send to client", which turns checked sheets into this org's box build quote. Functions + DI.
 *
 * Every entry point sits behind the same gate the quote paths use — the RFQ share
 * (`resolveQuotingProject`) and submitted requirements — and every read and write is scoped by
 * the caller's VENDOR org. The workbook is the vendor's own cost; nothing here is visible to the
 * customer except what a send writes into the quote offer.
 *
 * The server always calculates: a save stores `calculateCosting(data)` beside the data, and a
 * client never sends a result. Every write is one transaction that locks the sheet row first,
 * applies the stage rule from boxbuild.costing.flow.ts to the stage it just read, and writes the
 * change with its `boxbuild_costing_events` row. `db` is a dependency for that reason, as in the
 * production and queries services.
 */
export const createBoxBuildCostingService = (deps: {
  db: DbClient;
  repo: BoxBuildCostingRepository;
  /** Project reads and the org's forwarded offer, for the gate and the client quote state. */
  quotes: Pick<
    BoxBuildQuotesRepository,
    | 'findProject'
    | 'findOrgSelectionByOrg'
    | 'findOfferWithMember'
    | 'listOffersByOrg'
    | 'listLinesByOfferIds'
  >;
  rfq: Pick<RfqService, 'resolveInvitedVendor'>;
  /** The platform USD→INR rate the `fxRate` check compares a sheet against. */
  fx: Pick<FxService, 'getRate'>;
  /** The quote service on a given client: a send runs the existing offer paths — create, edit,
   *  save each category, withdraw and forward — on its own transaction, so their rules apply
   *  unchanged and the whole send commits or rolls back as one. */
  quotesOn: (db: DbClient) => CostingQuotePort;
  log: Logger;
}) => {
  const { db, repo, quotes, rfq, fx, quotesOn, log } = deps;

  /** The project, through the RFQ share, once the customer has submitted its requirements. */
  const resolveProject = async (actor: CostingActor): Promise<BoxBuildQuoteProject> => {
    const project = await resolveQuotingProject(
      { rfq, repo: quotes },
      actor.projectId,
      actor.vendorOrgId,
    );
    assertRequirementsSubmitted(project);
    return project;
  };

  /** A sheet as the API returns it, for a read. */
  const loadSheet = async (
    actor: CostingActor,
    sheetId: string,
  ): Promise<CostingSheet> => {
    const view = await repo.findSheet(actor.projectId, actor.vendorOrgId, sheetId);
    if (!view) throw sheetNotFound();
    return toCostingSheet(view);
  };

  /**
   * The sheet as this transaction left it, read on the transaction itself — what every write
   * returns. The row is still locked here, so the `updatedAt` the client gets back is the one ITS
   * write stamped. A read after commit could hand it a later writer's token instead, and the
   * client's next save would then pass the stale check and overwrite that writer's edit.
   */
  const writtenSheet = async (
    costing: BoxBuildCostingRepository,
    actor: CostingActor,
    sheetId: string,
  ): Promise<CostingSheet> => {
    const view = await costing.findSheet(actor.projectId, actor.vendorOrgId, sheetId);
    if (!view) throw sheetNotFound();
    return toCostingSheet(view);
  };

  const eventOf = (
    sheet: Pick<BoxBuildCostingSheetRow, 'id' | 'projectId' | 'vendorOrgId' | 'revision'>,
    kind: BoxBuildCostingEventKind,
    actor: CostingActor,
    extra: { note?: string | null; payload?: Record<string, unknown> } = {},
  ): NewCostingEvent => ({
    sheetId: sheet.id,
    projectId: sheet.projectId,
    vendorOrgId: sheet.vendorOrgId,
    actorMembershipId: actor.membershipId,
    kind,
    revision: sheet.revision,
    note: extra.note ?? null,
    payload: extra.payload ?? null,
  });

  /** The stage a transition lands in, or the refusal naming the stages it may start from. */
  const transitionOrRefuse = (
    sheet: BoxBuildCostingSheetRow,
    transition: CostingTransition,
  ) => {
    const next = nextCostingStage(sheet.stage, transition);
    if (!next) {
      throw createError(
        409,
        `A sheet in "${sheet.stage}" cannot be moved by "${transition}"`,
        {
          code: 'BOXBUILD_COSTING_STAGE_INVALID',
          details: { stage: sheet.stage, allowedFrom: allowedFrom(transition) },
        },
      );
    }
    return next;
  };

  /**
   * The platform's USD→INR rate, or null when none is stored. A missing rate is something the
   * `fxRate` check reports to the checker, not a reason to refuse the check.
   */
  const platformUsdInr = async (): Promise<number | null> => {
    try {
      return (await fx.getRate('USD', 'INR')).rate;
    } catch (err) {
      if (isHttpError(err) && err.status === 422) {
        log.warn({ err }, 'no platform USD->INR rate to check a costing sheet against');
        return null;
      }
      throw err;
    }
  };

  /**
   * This org's sheets on the project without their workbooks, and where its costing stands with
   * the customer (the forwarded offer and the sheets it was written from).
   */
  const listSheets = async (actor: CostingActor): Promise<CostingSheetList> => {
    await resolveProject(actor);
    const [rows, selection] = await Promise.all([
      repo.listSheets(actor.projectId, actor.vendorOrgId),
      quotes.findOrgSelectionByOrg(actor.projectId, actor.vendorOrgId),
    ]);
    const forwardedOfferId = selection?.selectedOfferId ?? null;
    const forwarded = forwardedOfferId
      ? await quotes.findOfferWithMember(forwardedOfferId)
      : undefined;
    return {
      sheets: rows.map(toCostingSheetListItem),
      clientQuote: toClientQuoteState(
        rows,
        forwardedOfferId,
        forwarded?.clientTerms ?? null,
      ),
    };
  };

  /**
   * A new sheet in `calculation`, from the body's workbook, a copy of another of this org's
   * sheets on the project (any stage — copying is how a similar SKU starts), or the template.
   */
  const createSheet = async (
    actor: CostingActor,
    input: CreateCostingSheetInput,
  ): Promise<CostingSheet> => {
    await resolveProject(actor);

    let data: CostingSheetData;
    let templateKey = COSTING_TEMPLATE_KEY;
    let source: 'data' | 'copy' | 'template';
    if (input.data) {
      data = input.data;
      source = 'data';
    } else if (input.copyFromSheetId) {
      const from = await repo.findSheet(
        actor.projectId,
        actor.vendorOrgId,
        input.copyFromSheetId,
      );
      if (!from) throw sheetNotFound();
      data = from.data;
      templateKey = from.templateKey;
      source = 'copy';
    } else {
      data = createCostingTemplateData();
      source = 'template';
    }
    const result = calculateCosting(data);

    const created = await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      // A bound on the table, counted without a lock: two creates landing together can overshoot
      // it by one, which is fine for a cap whose job is to stop a runaway client.
      const existing = await costing.countSheets(actor.projectId, actor.vendorOrgId);
      if (existing >= MAX_BOX_BUILD_COSTING_SHEETS_PER_PROJECT) {
        throw createError(
          409,
          `A project can hold at most ${MAX_BOX_BUILD_COSTING_SHEETS_PER_PROJECT} costing sheets per vendor`,
          { code: 'BOXBUILD_COSTING_LIMIT' },
        );
      }
      // Stamped here rather than by the column default: the database's microseconds would not
      // survive the trip to a JS Date and back, and `updatedAt` is the token a save presents.
      const now = new Date();
      const row = await costing.insertSheet({
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        title: input.title,
        skuCode: input.skuCode,
        templateKey,
        stage: 'calculation',
        revision: 1,
        data,
        result,
        preparedByMembershipId: actor.membershipId,
        createdAt: now,
        updatedAt: now,
      });
      await costing.insertEvents([
        eventOf(row, 'created', actor, {
          payload: {
            source,
            copyFromSheetId: input.copyFromSheetId ?? null,
            unitPriceUsd: result.summary.unitPriceUsd,
          },
        }),
      ]);
      return writtenSheet(costing, actor, row.id);
    });

    log.info(
      {
        sheetId: created.id,
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        source,
        bomLines: data.bomLines.length,
      },
      'box build costing sheet created',
    );
    return created;
  };

  const getSheet = async (
    actor: CostingActor,
    sheetId: string,
  ): Promise<CostingSheet> => {
    await resolveProject(actor);
    return loadSheet(actor, sheetId);
  };

  /**
   * Save a sheet whole and store the engine's calculation of it. Only in `calculation`
   * (409 BOXBUILD_COSTING_LOCKED), and only from the state the client last read: a revision or
   * `updatedAt` that moved on since is 409 BOXBUILD_COSTING_STALE, with the current pair in
   * `details`, rather than a silent overwrite of someone else's edit.
   */
  const saveSheet = async (
    actor: CostingActor,
    sheetId: string,
    input: UpdateCostingSheetInput,
  ): Promise<CostingSheet> => {
    await resolveProject(actor);
    // Pure CPU, so it runs before the lock rather than while holding it.
    const result = calculateCosting(input.data);

    const saved = await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      const sheet = await costing.lockSheet(actor.projectId, actor.vendorOrgId, sheetId);
      if (!sheet) throw sheetNotFound();
      if (!isCostingEditable(sheet.stage)) {
        throw createError(
          409,
          `This sheet is in "${sheet.stage}" and can only be changed after it is reopened`,
          { code: 'BOXBUILD_COSTING_LOCKED', details: { stage: sheet.stage } },
        );
      }
      if (
        sheet.revision !== input.expectedRevision ||
        sheet.updatedAt.getTime() !== Date.parse(input.expectedUpdatedAt)
      ) {
        throw createError(409, 'This sheet changed since it was loaded; reload it', {
          code: 'BOXBUILD_COSTING_STALE',
          details: { revision: sheet.revision, updatedAt: sheet.updatedAt.toISOString() },
        });
      }

      await costing.updateSheet(sheet.id, {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.skuCode === undefined ? {} : { skuCode: input.skuCode }),
        data: input.data,
        result,
        updatedAt: nextUpdatedAt(sheet.updatedAt),
      });
      await costing.insertEvents([
        eventOf(sheet, 'saved', actor, {
          payload: { unitPriceUsd: result.summary.unitPriceUsd },
        }),
      ]);
      return writtenSheet(costing, actor, sheet.id);
    });

    // Debug, not info: the workbench autosaves every few seconds while someone types.
    log.debug(
      { sheetId, projectId: actor.projectId, unitPriceUsd: result.summary.unitPriceUsd },
      'box build costing sheet saved',
    );
    return saved;
  };

  /** Hand the sheet to a checker. The submitter becomes its preparer: they vouch for this
   *  revision. */
  const submitSheet = async (
    actor: CostingActor,
    sheetId: string,
  ): Promise<CostingSheet> => {
    await resolveProject(actor);
    const submitted = await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      const sheet = await costing.lockSheet(actor.projectId, actor.vendorOrgId, sheetId);
      if (!sheet) throw sheetNotFound();
      const stage = transitionOrRefuse(sheet, 'submit');
      await costing.updateSheet(sheet.id, {
        stage,
        preparedByMembershipId: actor.membershipId,
        checkedByMembershipId: null,
        checkedAt: null,
        updatedAt: nextUpdatedAt(sheet.updatedAt),
      });
      await costing.insertEvents([eventOf(sheet, TRANSITION_EVENTS.submit, actor)]);
      return writtenSheet(costing, actor, sheet.id);
    });
    log.info(
      { sheetId, projectId: actor.projectId },
      'box build costing sheet submitted',
    );
    return submitted;
  };

  /** The automatic checks as they stand now, for the checker to read. Stores nothing. */
  const runChecks = async (
    actor: CostingActor,
    sheetId: string,
  ): Promise<RunCostingChecksResponse> => {
    await resolveProject(actor);
    const [sheet, platformRate] = await Promise.all([
      repo.findSheet(actor.projectId, actor.vendorOrgId, sheetId),
      platformUsdInr(),
    ]);
    if (!sheet) throw sheetNotFound();
    return {
      autoChecks: runCostingChecks({
        data: sheet.data,
        storedResult: sheet.result,
        platformFxInrPerUsd: platformRate,
      }),
    };
  };

  /**
   * The checker's decision on a sheet in `checking`. The automatic checks are re-run here, under
   * the lock, and stored with the checklist and verdict. Approving needs every automatic check
   * clear of `fail` and every manual check ticked (409 BOXBUILD_COSTING_CHECK_FAILED, naming
   * them); sending back needs a note, which the schema enforces. Anyone with quote rights may
   * check, the preparer included — the owner's decision, not an oversight.
   */
  const checkSheet = async (
    actor: CostingActor,
    sheetId: string,
    input: CheckCostingSheetInput,
  ): Promise<CostingSheet> => {
    await resolveProject(actor);
    const platformRate = await platformUsdInr();
    const transition: CostingTransition =
      input.verdict === 'approved' ? 'approve' : 'sendBack';

    const outcome = await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      const sheet = await costing.lockSheet(actor.projectId, actor.vendorOrgId, sheetId);
      if (!sheet) throw sheetNotFound();
      const stage = transitionOrRefuse(sheet, transition);

      const autoChecks = runCostingChecks({
        data: sheet.data,
        storedResult: sheet.result,
        platformFxInrPerUsd: platformRate,
      });
      const given = new Map(input.manualChecks.map((check) => [check.key, check]));
      const manualChecks = BOX_BUILD_COSTING_MANUAL_CHECK_KEYS.map((key) => ({
        key,
        label: MANUAL_CHECK_LABELS[key],
        checked: given.get(key)?.checked ?? false,
        comment: given.get(key)?.comment ?? '',
      }));

      const failedAutoChecks = failedCheckKeys(autoChecks);
      const uncheckedManualChecks = manualChecks
        .filter((check) => !check.checked)
        .map((check) => check.key);
      if (
        transition === 'approve' &&
        (failedAutoChecks.length > 0 || uncheckedManualChecks.length > 0)
      ) {
        throw createError(
          409,
          'This sheet cannot be approved while a check fails or a checklist item is unticked',
          {
            code: 'BOXBUILD_COSTING_CHECK_FAILED',
            details: { failedAutoChecks, uncheckedManualChecks },
          },
        );
      }

      const now = nextUpdatedAt(sheet.updatedAt);
      const record: CostingCheckRecord = {
        ranAt: now.toISOString(),
        ranBy: { membershipId: actor.membershipId, name: actor.userName },
        autoChecks,
        manualChecks,
        verdict: input.verdict,
        note: input.note,
      };
      const approved = transition === 'approve';
      await costing.updateSheet(sheet.id, {
        stage,
        checkResult: record,
        checkedByMembershipId: approved ? actor.membershipId : null,
        checkedAt: approved ? now : null,
        updatedAt: now,
      });
      await costing.insertEvents([
        eventOf(sheet, TRANSITION_EVENTS[transition], actor, {
          note: input.note || null,
          payload: {
            warnings: autoChecks.filter((check) => check.status === 'warn').length,
            failedAutoChecks,
          },
        }),
      ]);
      return { failedAutoChecks, sheet: await writtenSheet(costing, actor, sheet.id) };
    });

    log.info(
      {
        sheetId,
        projectId: actor.projectId,
        verdict: input.verdict,
        failedAutoChecks: outcome.failedAutoChecks,
      },
      input.verdict === 'approved'
        ? 'box build costing sheet approved'
        : 'box build costing sheet sent back',
    );
    return outcome.sheet;
  };

  /**
   * Back to `calculation` for changes, as a new revision. A sent sheet's quote stays with the
   * customer as it was — reopening does not withdraw it — and the list reports the quote stale
   * until the sheet is checked and sent again.
   */
  const reopenSheet = async (
    actor: CostingActor,
    sheetId: string,
    input: ReopenCostingSheetInput,
  ): Promise<CostingSheet> => {
    await resolveProject(actor);
    const reopened = await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      const sheet = await costing.lockSheet(actor.projectId, actor.vendorOrgId, sheetId);
      if (!sheet) throw sheetNotFound();
      const stage = transitionOrRefuse(sheet, 'reopen');
      const updated = await costing.updateSheet(sheet.id, {
        stage,
        revision: sheet.revision + 1,
        checkedByMembershipId: null,
        checkedAt: null,
        updatedAt: nextUpdatedAt(sheet.updatedAt),
      });
      await costing.insertEvents([
        eventOf(updated ?? sheet, TRANSITION_EVENTS.reopen, actor, {
          note: input.note ?? null,
          payload: { fromStage: sheet.stage, fromRevision: sheet.revision },
        }),
      ]);
      return writtenSheet(costing, actor, sheet.id);
    });
    log.info({ sheetId, projectId: actor.projectId }, 'box build costing sheet reopened');
    return reopened;
  };

  /** Delete a sheet still in `calculation` that was never sent: a sheet the customer was quoted
   *  from is the record of that quote. The `deleted` event outlives it. */
  const deleteSheet = async (actor: CostingActor, sheetId: string): Promise<void> => {
    await resolveProject(actor);
    await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      const sheet = await costing.lockSheet(actor.projectId, actor.vendorOrgId, sheetId);
      if (!sheet) throw sheetNotFound();
      if (!isCostingDeletable(sheet)) {
        throw createError(
          409,
          sheet.sentRevision !== null
            ? 'This sheet has been sent to the customer and is kept as the record of that quote'
            : `This sheet is in "${sheet.stage}"; reopen it before deleting`,
          { code: 'BOXBUILD_COSTING_LOCKED', details: { stage: sheet.stage } },
        );
      }
      await costing.insertEvents([
        eventOf(sheet, 'deleted', actor, {
          payload: { title: sheet.title, skuCode: sheet.skuCode },
        }),
      ]);
      await costing.deleteSheet(sheet.id);
    });
    log.info({ sheetId, projectId: actor.projectId }, 'box build costing sheet deleted');
  };

  /** The requested sheets in the order asked for, or a 404 naming the ids that are not this
   *  org's sheets on the project. */
  const pickSheets = (
    rows: BoxBuildCostingSheetRow[],
    sheetIds: string[],
  ): BoxBuildCostingSheetRow[] => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const missing = sheetIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw createError(404, 'Costing sheet not found', {
        code: 'BOXBUILD_COSTING_NOT_FOUND',
        details: { sheetIds: missing },
      });
    }
    return sheetIds.flatMap((id) => byId.get(id) ?? []);
  };

  /**
   * Price each sheet for the customer in `currency`, and find the categories with a price this
   * project does not buy. A figure too large for a money column is the quote paths' own 400.
   */
  const priceForClient = (
    sheets: BoxBuildCostingSheetRow[],
    currency: Currency,
    project: BoxBuildQuoteProject,
  ): { priced: PricedSheet[]; outOfScope: BoxBuildLineKind[] } => {
    const priced = sheets.map((sheet) => ({
      sheet,
      pricing: priceSheetForClient(
        sheet.data,
        sheet.result,
        currencyFactorOf(sheet.data, currency),
      ),
    }));
    const tooLarge = priced.filter(({ pricing }) => !pricing.fits);
    if (tooLarge.length > 0) {
      throw createError(400, 'A sheet is priced larger than a quote can hold', {
        code: 'BOXBUILD_QUOTE_AMOUNT_TOO_LARGE',
        details: { sheetIds: tooLarge.map(({ sheet }) => sheet.id) },
      });
    }
    const inScope = new Set(lineKindsInScope(project));
    const outOfScope = COSTING_CATEGORY_KEYS.filter(
      (kind) =>
        !inScope.has(kind) &&
        priced.some(({ pricing }) => pricing.categories[kind].sourcedUnit > 0n),
    );
    return { priced, outOfScope };
  };

  /**
   * Every open item on the sheets the customer may see, the same item on several SKUs (copied
   * sheets) listed once. An item typed "Internal" is the preparer's own note (placeholder rates,
   * duty not costed) and never leaves the vendor.
   */
  const collectOpenItems = (sheets: BoxBuildCostingSheetRow[]) => {
    const seen = new Set<string>();
    return sheets
      .flatMap((sheet) => sheet.data.openItems)
      .filter((item) => item.type.trim().toLowerCase() !== 'internal')
      .map((item) => ({ item: item.item, type: item.type, action: item.action }))
      .filter((item) => {
        const key = JSON.stringify(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  };

  /**
   * What the customer would be shown for these sheets in this currency, by the rule a send
   * writes with, and what would stop a send: sheets not yet checked, priced categories this
   * project does not buy, and categories the sheets would zero over a hand-typed price on the
   * caller's own offer — the offer the caller's send would write. Reads only.
   */
  const previewClientQuote = async (
    actor: CostingActor,
    query: ClientQuotePreviewQuery,
  ): Promise<ClientQuotePreview> => {
    const project = await resolveProject(actor);
    const sheets = pickSheets(
      await repo.findSheets(actor.projectId, actor.vendorOrgId),
      query.sheetIds,
    );
    const { priced, outOfScope } = priceForClient(sheets, query.currency, project);
    const own = (await quotes.listOffersByOrg(actor.projectId, actor.vendorOrgId)).find(
      (offer) => offer.quotedByMembershipId === actor.membershipId,
    );
    const handPriced = handPricedLineKinds({
      lineKinds: lineKindsInScope(project),
      priced: priced.map(({ pricing }) => pricing),
      savedLines: own ? await quotes.listLinesByOfferIds([own.id]) : [],
      offerIsFromCosting: own?.clientTerms != null,
    });
    return {
      currency: query.currency,
      sheets: priced.map(({ sheet, pricing }) => toClientTermsSheet(sheet, pricing)),
      subtotal: toDecimal(
        priced.reduce((sum, { pricing }) => sum + pricing.contractValue, 0n),
      ),
      nreTotal: toDecimal(
        priced.reduce((sum, { pricing }) => sum + pricing.nreTotal, 0n),
      ),
      openItems: collectOpenItems(sheets),
      notCheckedSheetIds: sheets
        .filter((sheet) => nextCostingStage(sheet.stage, 'send') === null)
        .map((sheet) => sheet.id),
      outOfScopeLineKinds: outOfScope,
      handPricedLineKinds: handPriced,
    };
  };

  /**
   * Send checked sheets to the customer as this org's box build quote — one transaction, through
   * the existing quote paths so their rules hold unchanged:
   *
   *  1. every sheet must be `checked` or `sent` (409 BOXBUILD_COSTING_NOT_CHECKED), and no
   *     category with a price may fall outside the project's scope (409
   *     BOXBUILD_COSTING_SCOPE_MISMATCH) — refused rather than silently dropping money;
   *  2. the org's forward is withdrawn (the quote path's withdraw — refused once the customer has
   *     accepted, BOXBUILD_QUOTE_ACCEPTED_LOCKED). Always, not only when the sender's own offer is
   *     forwarded: it takes the quote sheet's lock before any offer lock, the order a forward
   *     takes them in, so a send and a concurrent forward cannot deadlock;
   *  3. the sender's offer is created (requirements submitted and approved, as creating one
   *     always needs) or its header updated to the send's note and currency. A category every
   *     sheet prices at nothing over a price someone typed by hand is refused (409
   *     BOXBUILD_COSTING_HAND_LINES) rather than zeroed out of the customer's quote;
   *  4. every category the project buys is saved through `saveLineAsVendor`: one sub-line per
   *     sheet with a non-zero price there, quantity = volume, the customer-money rule's sourced
   *     unit cost and margin — or no working at all (priced at nothing) when no sheet has one.
   *     The category's note is kept. Forwarding requires every in-scope category saved, so all
   *     of them always are;
   *  5. the client terms are stored, and the offer's subtotal is proved equal to their contract
   *     values (409 BOXBUILD_COSTING_OFFER_MISMATCH if the offer holds anything else);
   *  6. the offer is forwarded (requirements approved, under the sheet lock);
   *  7. the sheets move to `sent`; a sheet left out of this send that was `sent` drops back to
   *     `checked`. Each move writes its event row.
   */
  const sendClientQuote = async (
    actor: CostingActor,
    input: SendClientQuoteInput,
  ): Promise<SendClientQuoteResponse> => {
    const project = await resolveProject(actor);
    const uomId = await repo.findActiveUomId(SUB_LINE_UOM_CODE);
    if (!uomId) {
      log.error(
        { code: SUB_LINE_UOM_CODE },
        'the unit costing sub-lines are written in is missing from the catalogue',
      );
      throw createError(500, 'The "Pieces" unit of measure is not in the catalogue', {
        code: 'BOXBUILD_COSTING_UOM_MISSING',
      });
    }

    const sent = await db.transaction(async (tx) => {
      const costing = createBoxBuildCostingRepository(tx);
      const quoteRepo = createBoxBuildQuotesRepository(tx);
      const quoteService = quotesOn(tx);

      const locked = await costing.lockProjectSheets(actor.projectId, actor.vendorOrgId);
      const sheets = pickSheets(locked, input.sheetIds);
      const notChecked = sheets.filter(
        (sheet) => nextCostingStage(sheet.stage, 'send') === null,
      );
      if (notChecked.length > 0) {
        throw createError(409, 'Only checked sheets can be sent to the customer', {
          code: 'BOXBUILD_COSTING_NOT_CHECKED',
          details: { sheetIds: notChecked.map((sheet) => sheet.id) },
        });
      }
      const { priced, outOfScope } = priceForClient(sheets, input.currency, project);
      if (outOfScope.length > 0) {
        throw createError(
          409,
          `These categories have a price but this project does not buy them: ${outOfScope.join(', ')}`,
          { code: 'BOXBUILD_COSTING_SCOPE_MISMATCH', details: { lineKinds: outOfScope } },
        );
      }

      const offerCtx = {
        vendorOrgId: actor.vendorOrgId,
        projectId: actor.projectId,
        membershipId: actor.membershipId,
      };
      await quoteService.setForwardedOfferAsVendor(offerCtx, { offerId: null });

      const { offers } = await quoteService.listOffersAsVendor(offerCtx);
      const own = offers.find(
        (offer) => offer.quotedByMembership?.id === actor.membershipId,
      );
      // An existing offer is edited (note only, for now) before its lines are read: the edit
      // takes the offer's row lock, so the lines and terms read next cannot change under the
      // send. The currency waits until after that read, because changing it clears the client
      // terms — the very thing that says the lines came from a send.
      const offer = own
        ? await quoteService.updateOfferAsVendor(
            { ...offerCtx, offerId: own.id, role: actor.role },
            { note: input.note ?? null },
          )
        : await quoteService.createOfferAsVendor(offerCtx, {
            currency: input.currency,
            taxRateBps: 0,
            note: input.note,
          });
      const lineKinds = lineKindsInScope(project);
      const handPriced = handPricedLineKinds({
        lineKinds,
        priced: priced.map(({ pricing }) => pricing),
        savedLines: offer.lines,
        offerIsFromCosting:
          (await quoteRepo.findOfferWithMember(offer.id))?.clientTerms != null,
      });
      if (handPriced.length > 0) {
        throw createError(
          409,
          `The sheets price these categories at nothing, but the offer holds a price typed by hand: ${handPriced.join(', ')}`,
          { code: 'BOXBUILD_COSTING_HAND_LINES', details: { lineKinds: handPriced } },
        );
      }
      if (offer.currency !== input.currency) {
        await quoteService.updateOfferAsVendor(
          { ...offerCtx, offerId: offer.id, role: actor.role },
          { currency: input.currency },
        );
      }
      const savedNotes = new Map(offer.lines.map((line) => [line.lineKind, line.note]));

      for (const lineKind of lineKinds) {
        const subLines = priced
          .filter(({ pricing }) => pricing.categories[lineKind].sourcedUnit > 0n)
          .map(({ sheet, pricing }) => ({
            uomId,
            packagingId: null,
            label: subLineLabel(sheet),
            quantity: pricing.volume,
            sourcedUnitCost: toDecimal(pricing.categories[lineKind].sourcedUnit),
            marginBps: pricing.marginBps,
            taxCode: null,
            amortization: false,
            description: `From costing sheet rev ${sheet.revision}`,
          }));
        // Through the same boundary a hand-priced save passes, so a sub-line written from a
        // sheet can never be one the quote API itself would refuse.
        const line = saveBoxBuildQuoteLineSchema.safeParse({
          costBreakdown: subLines.length > 0 ? subLines : null,
          note: savedNotes.get(lineKind) ?? null,
        });
        if (!line.success) {
          throw createError(
            400,
            `The ${lineKind} line cannot be written: ${line.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
            { code: 'BOXBUILD_COSTING_LINE_INVALID' },
          );
        }
        await quoteService.saveLineAsVendor(
          { ...offerCtx, offerId: offer.id, role: actor.role, lineKind },
          line.data,
        );
      }

      const subtotal = priced.reduce(
        (sum, { pricing }) => sum + pricing.contractValue,
        0n,
      );
      const sentAt = new Date();
      const terms: BoxBuildClientTerms = {
        source: 'costing',
        sentAt: sentAt.toISOString(),
        sheets: priced.map(({ sheet, pricing }) => toClientTermsSheet(sheet, pricing)),
        currency: input.currency,
        validUntil: input.validUntil,
        paymentTerms: input.paymentTerms,
        deliveryTerms: input.deliveryTerms,
        leadTime: input.leadTime,
        assumptions: input.assumptions,
        openItems: input.includeOpenItems ? collectOpenItems(sheets) : [],
        note: input.note ?? null,
      };
      await quoteRepo.setClientTerms(offer.id, terms);

      // The terms and the lines come from one pricing, so this can only fail if the offer holds
      // a line the costing did not write — and then the customer would be shown a total the
      // terms do not explain.
      const written = await quoteRepo.findOfferWithMember(offer.id);
      if (written?.subtotalAmount !== toDecimal(subtotal)) {
        throw createError(
          409,
          'The offer holds lines the costing sheets do not price; it cannot be sent as is',
          {
            code: 'BOXBUILD_COSTING_OFFER_MISMATCH',
            details: {
              offerSubtotal: written?.subtotalAmount ?? null,
              costingSubtotal: toDecimal(subtotal),
            },
          },
        );
      }

      const { forwardedOfferId } = await quoteService.setForwardedOfferAsVendor(
        offerCtx,
        {
          offerId: offer.id,
        },
      );

      const included = new Set(sheets.map((sheet) => sheet.id));
      const events: NewCostingEvent[] = [];
      for (const { sheet, pricing } of priced) {
        await costing.updateSheet(sheet.id, {
          stage: 'sent',
          sentRevision: sheet.revision,
          sentAt,
          updatedAt: nextUpdatedAt(sheet.updatedAt),
        });
        events.push(
          eventOf(sheet, TRANSITION_EVENTS.send, actor, {
            payload: {
              offerId: offer.id,
              currency: input.currency,
              unitPrice: toDecimal(pricing.unitPrice),
            },
          }),
        );
      }
      for (const sheet of locked) {
        if (included.has(sheet.id)) continue;
        const stage = nextCostingStage(sheet.stage, 'unsend');
        if (!stage) continue;
        await costing.updateSheet(sheet.id, {
          stage,
          updatedAt: nextUpdatedAt(sheet.updatedAt),
        });
        events.push(
          eventOf(sheet, TRANSITION_EVENTS.unsend, actor, {
            payload: { offerId: offer.id },
          }),
        );
      }
      await costing.insertEvents(events);

      // Read on the transaction, with every sheet still locked, for the reason `writtenSheet`
      // gives: the tokens returned are the ones this send stamped.
      const rows = await costing.listSheets(actor.projectId, actor.vendorOrgId);
      return {
        offerId: offer.id,
        forwardedOfferId,
        subtotal: toDecimal(subtotal),
        sheets: rows.map(toCostingSheetListItem),
      };
    });

    log.info(
      {
        projectId: actor.projectId,
        vendorOrgId: actor.vendorOrgId,
        offerId: sent.offerId,
        sheetIds: input.sheetIds,
        currency: input.currency,
        subtotal: sent.subtotal,
      },
      'box build costing sent to client',
    );

    return {
      offerId: sent.offerId,
      forwardedOfferId: sent.forwardedOfferId,
      sheets: sent.sheets,
    };
  };

  return {
    listSheets,
    createSheet,
    getSheet,
    saveSheet,
    submitSheet,
    runChecks,
    checkSheet,
    reopenSheet,
    deleteSheet,
    previewClientQuote,
    sendClientQuote,
  };
};

export type BoxBuildCostingService = ReturnType<typeof createBoxBuildCostingService>;
