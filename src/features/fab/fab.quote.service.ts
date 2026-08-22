import type { Logger } from 'pino';
import type { FabQuoteFailureReason } from './fab.constants.js';
import type {
  FabQuoteRepository,
  FabQuoteWithVendors,
  NewFabVendorQuote,
} from './fab.quote.repository.js';
import type { CreateFabProjectInput } from './fab-schemas/index.js';
import { isJlcpcbConfigured, requestJlcpcbQuote } from './providers/jlcpcb/jlcpcb.api.js';
import { buildJlcpcbRequest } from './providers/jlcpcb/jlcpcb.mapper.js';

/**
 * Quoting a fabrication project.
 *
 * Split from fab.service.ts because creating a project and pricing one fail in different
 * ways: a create either works or is a client error, while a quote depends on a third
 * party that can be slow, rate-limited, or simply not configured here. Keeping them apart
 * is what lets a provider outage leave a perfectly good project behind.
 *
 * Vocabulary, because the two are easy to conflate: a **provider** is an API integration
 * we built (`providers/jlcpcb`, and later nextpcb/pcbway) — it is fetched from. A
 * **vendor** is an organization inside this system that prices work itself, recorded as
 * `source = 'vendor'` with a `quoted_by_org_id`. Both land in fab_vendor_quotes; only
 * providers are called from here.
 */

/** How long a vendor price is treated as current before a re-quote is warranted. */
const QUOTE_VALIDITY_DAYS = 7;

/** A date `days` from now — how long a quoted price is treated as still good. */
const addDays = (days: number): Date => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
};

/**
 * Pull the comparable numbers out of a vendor payload.
 *
 * Nothing in the reference destructures JLCPCB's response — it is stored and read only by
 * the frontend — so the field names here are inferred, not documented. Anything we can't
 * find stays null and the raw payload is kept whole, which is why `response` exists: a
 * missing total is a parsing gap, never lost data. Tighten this once real responses have
 * been observed.
 */
const extractPrice = (
  data: unknown,
): {
  totalPrice: string | null;
  currency: string | null;
  leadTimeDays: number | null;
} => {
  const empty = { totalPrice: null, currency: null, leadTimeDays: null };
  if (typeof data !== 'object' || data === null) return empty;

  const payload = data as Record<string, unknown>;
  // JLC nests the result under `data` on a success envelope.
  const body = (
    typeof payload.data === 'object' && payload.data !== null ? payload.data : payload
  ) as Record<string, unknown>;

  const numeric = (value: unknown): string | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (
      typeof value === 'string' &&
      value.trim() !== '' &&
      !Number.isNaN(Number(value))
    ) {
      return value;
    }
    return null;
  };

  const total =
    numeric(body.totalPrice) ?? numeric(body.total) ?? numeric(body.finalPrice) ?? null;
  const currency = typeof body.currency === 'string' ? body.currency : null;
  const lead =
    typeof body.leadTimeDays === 'number'
      ? body.leadTimeDays
      : typeof body.achieveDate === 'number'
        ? body.achieveDate
        : null;

  return { totalPrice: total, currency, leadTimeDays: lead };
};

export const createFabQuoteService = (deps: {
  repo: FabQuoteRepository;
  log: Logger;
}) => {
  const { repo, log } = deps;

  /** One source's attempt, always resolved into a row — priced or refused. */
  const quoteWithJlcpcb = async (
    input: CreateFabProjectInput,
    ctx: { projectId: string; orgId: string },
  ): Promise<NewFabVendorQuote> => {
    const base = {
      // project + org denormalized onto every row: the composite FK to fab_projects is
      // what makes the pair unfalsifiable, so both must be present from the first insert.
      projectId: ctx.projectId,
      orgId: ctx.orgId,
      source: 'jlcpcb',
      quotedByOrgId: null,
      submittedByMembershipId: null,
    } satisfies Partial<NewFabVendorQuote> & {
      projectId: string;
      source: string;
      orgId: string;
    };

    if (!isJlcpcbConfigured()) {
      log.warn({ projectId: ctx.projectId }, 'JLCPCB credentials absent; skipping quote');
      return { ...base, reason: 'credentials_missing' };
    }

    let request: ReturnType<typeof buildJlcpcbRequest>;

    try {
      request = buildJlcpcbRequest(input);
    } catch (error) {
      // The mapper refuses options JLCPCB has no code for (e.g. the 2D-barcode mark).
      // That is a fact about this vendor, not a bad request, so it is recorded as a
      // failed attempt rather than surfaced as a 4xx on project creation.
      const detail = error instanceof Error ? error.message : 'unmappable configuration';
      log.warn({ projectId: ctx.projectId, detail }, 'JLCPCB cannot express this board');
      return { ...base, reason: 'invalid_params' };
    }

    const result = await requestJlcpcbQuote(request);

    if (!result.ok) {
      log.warn(
        { projectId: ctx.projectId, reason: result.reason, detail: result.detail },
        'JLCPCB quote failed',
      );
      return {
        ...base,
        requestParams: request,
        reason: result.reason satisfies FabQuoteFailureReason,
      };
    }

    const { totalPrice, currency, leadTimeDays } = extractPrice(result.data);
    // Only a real price has a window to hold for; a `no_price` answer qualifies nothing.
    const validUntil = totalPrice === null ? null : addDays(QUOTE_VALIDITY_DAYS);
    return {
      ...base,
      requestParams: request,
      response: result.data,
      totalPrice,
      currency,
      leadTimeDays,
      validUntil,
      // A priced answer with no parseable total is still an answer; `no_price` records
      // that we got one and couldn't use it, which is a different problem from a refusal.
      reason: totalPrice === null ? 'no_price' : null,
      respondedAt: new Date(),
    };
  };

  /**
   * Ask every configured source to price this project, and record the run.
   *
   * Never throws for a vendor problem: each source's outcome — a price, a refusal, or an
   * error — becomes a row. The caller has already committed the project, so the only
   * thing a thrown error could achieve here is losing the record of having asked.
   */
  const quoteProject = async (
    input: CreateFabProjectInput,
    ctx: { orgId: string; projectId: string; membershipId: string },
  ): Promise<FabQuoteWithVendors> => {
    const attempts: NewFabVendorQuote[] = [];

    // Today JLCPCB is the only adapter. NextPCB and PCBWay slot in as further entries
    // here; the schema and the roll-up already handle several sources per run.
    attempts.push(await quoteWithJlcpcb(input, ctx));

    const run = await repo.createRun(
      {
        projectId: ctx.projectId,
        orgId: ctx.orgId,
        requestedByMembershipId: ctx.membershipId,
      },
      attempts,
    );

    log.info(
      {
        projectId: ctx.projectId,
        quoteId: run.quote.id,
        // Logged from the rows just written, not from a stored column — there isn't one.
        priced: attempts.filter((a) => !a.reason).length,
        sources: attempts.length,
      },
      'fab quote run recorded',
    );

    return run;
  };

  /** The project's current quote, or undefined if it was never quoted. */
  const getCurrentQuote = (
    orgId: string,
    projectId: string,
  ): Promise<FabQuoteWithVendors | undefined> =>
    repo.findCurrentByProject(orgId, projectId);

  return { quoteProject, getCurrentQuote };
};

export type FabQuoteService = ReturnType<typeof createFabQuoteService>;
