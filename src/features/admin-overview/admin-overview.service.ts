import type { Logger } from 'pino';
import type { CapaRepository } from '../capa/capa.repository.js';
import type { InwardRepository } from '../inward/inward.repository.js';
import type { IqcRepository } from '../iqc/iqc.repository.js';
import type { NcrRepository } from '../ncr/ncr.repository.js';
import type { OrderListRow } from '../orders/orders.repository.js';
import type { OrdersRepository } from '../orders/orders.repository.js';
import type { OrganizationsRepository } from '../organizations/organizations.repository.js';
import type { PoPiListRow, PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { InwardStatus } from '../../shared/constants/constants.js';
import type {
  AdminOverviewException,
  AdminOverviewMotion,
  AdminOverviewResponse,
} from './admin-overview.schema.js';
import type {
  AdminOverviewRepository,
  DelayedShipmentRow,
} from './admin-overview.repository.js';

/** Rows on each home-page list. The cards use totals, not this length. */
const RECENT_LIMIT = 5;

// A module list's `total` is the whole answer, so fetch no rows.
const COUNT_ONLY = { limit: 0, offset: 0 } as const;

const RECENT = { limit: RECENT_LIMIT, offset: 0 } as const;

const sentence = (...parts: Array<string | null | undefined>): string =>
  parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(' · ');

const iso = (value: Date): string => value.toISOString();

const boughtOrSold = (
  side: 'customer' | 'vendor' | 'buyer' | 'seller',
): 'bought' | 'sold' => (side === 'vendor' || side === 'seller' ? 'sold' : 'bought');

const sideWord = (side: 'bought' | 'sold'): string =>
  side === 'bought' ? 'Bought' : 'Sold';

/** Newest first. ISO timestamps sort as text; `id` keeps a tie stable. */
const takeRecent = <T extends { updatedAt: string; id: string }>(
  rows: T[],
  limit: number,
): T[] =>
  [...rows]
    .sort((a, b) => {
      if (a.updatedAt === b.updatedAt) return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
      return a.updatedAt < b.updatedAt ? 1 : -1;
    })
    .slice(0, limit);

const toPurchaseOrder = (row: PoPiListRow): AdminOverviewMotion => {
  const side = boughtOrSold(row.side);
  const counterparty = row.side === 'vendor' ? row.customerOrgName : row.vendorOrgName;
  const phase = row.status === 'pi_issued' ? 'pi' : 'po';
  const number = phase === 'pi' ? row.piNumber || row.poNumber : row.poNumber;
  return {
    kind: 'purchase_order',
    id: row.id,
    projectId: row.projectId,
    phase,
    side,
    title: number || row.projectName,
    subtitle: sentence(sideWord(side), counterparty, number ? row.projectName : null),
    status: row.status,
    updatedAt: iso(row.updatedAt),
  };
};

const toOrder = (row: OrderListRow): AdminOverviewMotion => {
  const side = boughtOrSold(row.side);
  const counterparty = row.side === 'seller' ? row.buyerOrgName : row.sellerOrgName;
  return {
    kind: 'order',
    id: row.id,
    orderId: row.id,
    side,
    title: row.projectName || row.orderNumber,
    // The badge reads the goods, not the commercial `open`: every row here is open.
    status: row.fulfilmentStatus,
    subtitle: sentence(
      sideWord(side),
      row.poNumber,
      row.projectName ? row.orderNumber : null,
      counterparty,
    ),
    updatedAt: iso(row.updatedAt),
  };
};

const toDelayedShipment = (row: DelayedShipmentRow): AdminOverviewException => {
  const side = boughtOrSold(row.side);
  return {
    kind: 'shipment_delayed',
    id: row.id,
    orderId: row.orderId,
    shipmentId: row.id,
    side,
    title: row.shipmentNumber,
    subtitle: sentence(sideWord(side), row.orderNumber, row.carrier),
    status: row.status,
    updatedAt: iso(row.updatedAt),
  };
};

const severityWord = (severity: string): string => {
  if (severity === 'major') return 'Major';
  if (severity === 'minor') return 'Minor';
  return severity;
};

/**
 * The admin home: one read of what is waiting on this organisation, on both faces.
 *
 * Reuse is the rule. A counter is a module list's `total` (or that module's own summary,
 * where the summary is the grouped form of the same list). The two short lists are the
 * first page of those lists, merged by when the row last moved. Only consignments are
 * read here: nothing else lists shipments across both sides of an order.
 *
 * Inventory is left out. The shared dev database is mid inventory-rework and the vendor
 * home already 500s when it counts stock; this board must not take the same fall.
 *
 * Read-only, so no transaction. The reads are independent and run together. A counter a
 * few milliseconds apart from its neighbour is harmless on a morning board.
 */
export const createAdminOverviewService = (deps: {
  overviewRepo: AdminOverviewRepository;
  organizationsRepo: OrganizationsRepository;
  poPiRepo: PoPiRepository;
  ordersRepo: OrdersRepository;
  inwardRepo: InwardRepository;
  iqcRepo: IqcRepository;
  ncrRepo: NcrRepository;
  capaRepo: CapaRepository;
  log: Logger;
}) => {
  const {
    overviewRepo,
    organizationsRepo,
    poPiRepo,
    ordersRepo,
    inwardRepo,
    iqcRepo,
    ncrRepo,
    capaRepo,
    log,
  } = deps;

  const get = async (orgId: string): Promise<AdminOverviewResponse> => {
    const startedAt = Date.now();
    const both = { side: 'both', orgId } as const;
    const inwardCount = (status: InwardStatus) =>
      inwardRepo.list(orgId, {
        status,
        sortBy: 'createdAt',
        sort: 'desc',
        ...COUNT_ONLY,
      });

    const [
      org,
      boughtWaiting,
      soldPoToAccept,
      soldPiToIssue,
      gateExpected,
      gateInProgress,
      gateVerified,
      inspections,
      rejectedTasks,
      openNcrs,
      capasOpen,
      capasInProgress,
      shipmentCounts,
      delayedShipments,
      posIssued,
      posAccepted,
      pisIssued,
      openOrders,
    ] = await Promise.all([
      organizationsRepo.findProfile(orgId),
      poPiRepo.listForCustomer(orgId, {
        status: 'pi_issued',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      poPiRepo.listForVendor(orgId, {
        status: 'po_issued',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      poPiRepo.listForVendor(orgId, {
        status: 'po_accepted',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      // No GRN yet. `completed` is the cut, so it is not part of the gate.
      inwardCount('expected'),
      inwardCount('in_progress'),
      inwardCount('verified'),
      // One grouped pass. `pendingApproval` already includes `reinspection_requested`,
      // so the open bench is the three buckets that are not approved or rejected.
      iqcRepo.getTasksSummary(orgId),
      iqcRepo.listTasks(orgId, { status: 'rejected', ...RECENT }),
      ncrRepo.listNcrs(orgId, { status: 'open', sort: 'desc', ...RECENT }),
      capaRepo.listCapas(orgId, { status: 'open', sort: 'desc', ...COUNT_ONLY }),
      capaRepo.listCapas(orgId, { status: 'in_progress', sort: 'desc', ...COUNT_ONLY }),
      overviewRepo.countShipments(orgId),
      overviewRepo.listDelayedShipments(orgId, RECENT_LIMIT),
      // The list filter is one status, so the handshake is three first pages merged.
      poPiRepo.listForAdmin(orgId, { status: 'po_issued', sort: 'desc', ...RECENT }),
      poPiRepo.listForAdmin(orgId, { status: 'po_accepted', sort: 'desc', ...RECENT }),
      poPiRepo.listForAdmin(orgId, { status: 'pi_issued', sort: 'desc', ...RECENT }),
      ordersRepo.list({
        scope: both,
        status: 'open',
        orderBy: 'updatedAt',
        ...RECENT,
      }),
    ]);

    const exceptions: AdminOverviewException[] = [
      ...rejectedTasks.rows.map(
        (row): AdminOverviewException => ({
          kind: 'iqc_rejected',
          id: row.id,
          taskId: row.id,
          title: row.taskNumber,
          subtitle: sentence(row.mpn, row.vendorName),
          status: 'rejected',
          updatedAt: iso(row.updatedAt),
        }),
      ),
      ...openNcrs.items.map(
        (row): AdminOverviewException => ({
          kind: 'ncr_open',
          id: row.id,
          ncrId: row.id,
          title: row.ncrNumber,
          subtitle: sentence(row.mpn, row.vendorName, severityWord(row.severity)),
          status: row.status,
          updatedAt: iso(row.updatedAt),
        }),
      ),
      ...delayedShipments.map(toDelayedShipment),
    ];

    const inMotion: AdminOverviewMotion[] = [
      ...posIssued.rows.map(toPurchaseOrder),
      ...posAccepted.rows.map(toPurchaseOrder),
      ...pisIssued.rows.map(toPurchaseOrder),
      ...openOrders.rows.map(toOrder),
    ];

    log.debug({ orgId, durationMs: Date.now() - startedAt }, 'admin overview assembled');

    return {
      org: { name: org?.name ?? '' },
      counts: {
        boughtWaiting: boughtWaiting.total,
        soldPoToAccept: soldPoToAccept.total,
        soldPiToIssue: soldPiToIssue.total,
        atTheGate: gateExpected.total + gateInProgress.total + gateVerified.total,
        inspectionsOpen:
          inspections.awaitingIqc + inspections.inProgress + inspections.pendingApproval,
        inspectionsRejected: inspections.rejected,
        ncrsOpen: openNcrs.total,
        capasOpen: capasOpen.total + capasInProgress.total,
        consignmentsReady: shipmentCounts.readyToDispatch,
        consignmentsDelayed: shipmentCounts.delayed,
      },
      exceptions: takeRecent(exceptions, RECENT_LIMIT),
      inMotion: takeRecent(inMotion, RECENT_LIMIT),
    };
  };

  return { get };
};

export type AdminOverviewService = ReturnType<typeof createAdminOverviewService>;
