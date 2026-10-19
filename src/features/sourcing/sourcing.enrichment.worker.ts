import {
  createDistributorCategoriesRepository,
  createDistributorCategoriesService,
} from '../distributor-categories/index.js';
import { logger } from '../../config/logger.js';
import type { DbClient } from '../../db/client.js';
import { embed } from '../../shared/bedrock.js';
import type { OfferReason } from '../../shared/constants/constants.js';
import { createQueueWorker, type QueueWorker } from '../../workers/queueWorker.js';
import { createHsnRepository } from '../mpn/mpn.hsn.repository.js';
import { promoteSettledRecipients } from '../rfq/rfq.repository.js';
import { createHsnService } from '../mpn/mpn.hsn.service.js';
import { createCatalogRepository } from './sourcing.catalog.repository.js';
import {
  createEnrichmentService,
  type FreezeOffer,
} from './sourcing.enrichment.service.js';
import { createLineRepository, type ClaimedLine } from './sourcing.line.repository.js';
import { createMirrorRepository } from './sourcing.mirror.repository.js';
import { createQuoteRepository } from './sourcing.quote.repository.js';
import { getConfiguredProviders } from './providers/index.js';

/**
 * The component-enrichment worker: one instance of the generic queueWorker whose
 * tick drains `bom_line_items`. It owns the status transitions — the service does
 * the enrichment and hands back a classification + the rows to freeze; here we
 * apply the retry policy and settle, always FREEZING BEFORE SETTLING so the quote
 * snapshot exists before the line is marked done (a crash between self-heals via
 * the sweep, since the freeze is idempotent). See docs/09-enrichment-service-plan.md.
 */

// Tuning as code defaults (see the plan §1). 1 worker × batch 20, retry cap 3.
const POLL_INTERVAL_MS = 3_000; // idle sleep when the queue is empty
const BATCH_SIZE = 20; // lines claimed + processed per tick
const MAX_ATTEMPTS = 2; // attempts (bumped on claim) before a line is failed
const STALE_FETCHING_MINUTES = 5; // reclaim lines stuck 'fetching' past this
const SWEEP_INTERVAL_MS = 2 * 60_000; // how often the crash sweep runs
// Give up on an origin line whose sourcing copy never appeared. Deliberately far longer than
// the chain needs — a copy and its lines are written seconds after the original, so anything
// still waiting this long is never coming.
const ORPHANED_AWAITING_MINUTES = 30;

/** Join the distinct reason codes on a line's offers into an error string. */
const summarizeReasons = (offers: FreezeOffer[]): string => {
  const reasons = [
    ...new Set(offers.map((o) => o.reason).filter((r): r is OfferReason => r != null)),
  ];
  return reasons.length > 0 ? reasons.join(', ') : 'unknown error';
};

export const createEnrichmentWorker = (db: DbClient): QueueWorker => {
  const lines = createLineRepository(db);
  const quote = createQuoteRepository(db);
  const mirror = createMirrorRepository(db);
  const service = createEnrichmentService({
    catalog: createCatalogRepository(db),
    providers: getConfiguredProviders(),
    hsn: createHsnService({ repo: createHsnRepository(db), embed }),
    distributorCategories: createDistributorCategoriesService({
      repo: createDistributorCategoriesRepository(db),
      log: logger,
    }),
  });

  /** Transient failure: retry under the cap, else freeze the error rows + fail. */
  const settleTransient = async (
    line: ClaimedLine,
    offers: FreezeOffer[],
    reason: string,
  ): Promise<void> => {
    if (line.attempts >= MAX_ATTEMPTS) {
      if (offers.length > 0) {
        await quote.freezeQuote({
          bomLineItemId: line.id,
          orgId: line.orgId,
          projectId: line.projectId,
          offers,
        });
      }
      await lines.markFailed(line.id, reason);
      await mirrorBack(line);
    } else {
      await lines.requeue(line.id);
    }
  };

  /**
   * Carry this line's result back to the project it was copied from, if it is a copy.
   *
   * Runs on every terminal outcome, including the ones with no price: a line nothing could
   * source still has to resolve on the original, or the customer sits looking at a progress
   * bar that will never move (note 40).
   *
   * ⚠️ Never allowed to fail the line. The copy is settled and correct by this point; a
   * mirror that throws would push a finished line back into the retry loop and re-fetch the
   * suppliers for nothing. Logged, and recoverable by re-copy.
   */
  const mirrorBack = async (line: ClaimedLine): Promise<void> => {
    try {
      const outcome = await mirror.mirrorSettledLine(line.id);
      if (outcome.skipped === 'NOT_A_COPY') return;
      logger.info(
        { lineId: line.id, ...outcome },
        'mirrored a settled line back to the project it was copied from',
      );
    } catch (err) {
      logger.error(
        { lineId: line.id, err },
        'mirror failed; the copy is priced and a re-copy can carry it across',
      );
    }
  };

  /** Enrich one claimed line, then freeze (if terminal) and settle its status. */
  const processLine = async (line: ClaimedLine): Promise<void> => {
    try {
      const outcome = await service.enrichLine(line);
      switch (outcome.status) {
        case 'sourced':
          await quote.freezeQuote({
            bomLineItemId: line.id,
            orgId: line.orgId,
            projectId: line.projectId,
            offers: outcome.offers,
          });
          await lines.markSourced(line.id, outcome.componentId);
          await mirrorBack(line);
          break;
        case 'no_source':
          await quote.freezeQuote({
            bomLineItemId: line.id,
            orgId: line.orgId,
            projectId: line.projectId,
            offers: outcome.offers,
          });
          await lines.markNoSource(line.id);
          await mirrorBack(line);
          break;
        case 'transient':
          await settleTransient(line, outcome.offers, summarizeReasons(outcome.offers));
          break;
        case 'failed':
          // Terminal by construction (e.g. no providers configured) — record the
          // reason as-is; retrying can't change the outcome.
          await lines.markFailed(line.id, outcome.reason);
          await mirrorBack(line);
          break;
      }
    } catch (err) {
      // Unexpected failure (DB error / bug) — treat as transient, no snapshot to
      // freeze. The line retries under the cap, then fails with the message.
      const message = err instanceof Error ? err.message : 'unknown error';
      logger.error({ lineId: line.id, mpn: line.rawMpn, err }, 'enrichment line threw');
      await settleTransient(line, [], message);
    }
  };

  // Crash recovery, time-gated so it runs periodically even when the queue is
  // never empty (a continuously-busy queue would otherwise never sweep). Runs
  // before the claim so a reclaimed row is picked up in this same tick.
  let lastSweepAt = 0;
  const maybeSweep = async (): Promise<void> => {
    if (Date.now() - lastSweepAt < SWEEP_INTERVAL_MS) return;
    lastSweepAt = Date.now();
    const reclaimed = await lines.sweepStale(STALE_FETCHING_MINUTES);
    if (reclaimed > 0) {
      logger.warn({ reclaimed }, 'reclaimed stale fetching lines');
    }
    // Lines waiting on a copy that was never made. Warn rather than info: every row here is a
    // customer who was shown a progress bar for half an hour, and an auto-copy that failed
    // without anyone noticing is the thing worth finding in the logs.
    /*
     * RFQ recipient statuses. Swept rather than written when an offer lands, because
     * "this vendor has quoted" is derived from the offers and the queue, and the offer write
     * could not see the rest of the batch — see `promoteSettledRecipients`.
     *
     * `info`, not `warn`, unlike the two sweeps around it: this is the normal way the status
     * advances, not evidence that something went wrong.
     */
    const promoted = await promoteSettledRecipients(db);
    if (promoted > 0) {
      logger.info({ promoted }, 'promoted settled RFQ recipients to submitted');
    }

    const orphaned = await lines.sweepOrphanedAwaitingQuote(ORPHANED_AWAITING_MINUTES);
    if (orphaned > 0) {
      logger.warn(
        { orphaned },
        'failed awaiting_quote lines whose sourcing copy never existed',
      );
    }
  };

  const tick = async (): Promise<number> => {
    await maybeSweep();
    const claimed = await lines.claimBatch(BATCH_SIZE);
    if (claimed.length === 0) return 0; // idle — sleep, then poll again
    // Process the batch concurrently; BATCH_SIZE bounds the in-flight count.
    await Promise.allSettled(claimed.map(processLine));
    return claimed.length;
  };

  return createQueueWorker({
    name: 'component-enrichment',
    pollIntervalMs: POLL_INTERVAL_MS,
    tick,
  });
};
