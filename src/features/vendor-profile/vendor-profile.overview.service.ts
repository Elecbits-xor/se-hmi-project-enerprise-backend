import type { Logger } from 'pino';
import { DEFAULT_PAYMENT_CURRENCY } from '../../shared/constants/constants.js';
import type { FacilitiesRepository } from '../facilities/facilities.repository.js';
import type { InventoryRepository } from '../inventory/inventory.repository.js';
import type { OrdersRepository } from '../orders/orders.repository.js';
import type { OrganizationsRepository } from '../organizations/organizations.repository.js';
import type { OrgInvitesRepository } from '../org-invites/org-invites.repository.js';
import { toPoPiListItem } from '../po-pi/po-pi.dto.js';
import type { PoPiRepository } from '../po-pi/po-pi.repository.js';
import type { RelationshipsRepository } from '../relationships/relationships.repository.js';
import { toRfqInboxItem } from '../rfq/rfq.dto.js';
import type { RfqRepository } from '../rfq/rfq.repository.js';
import { toVendorOverviewOrder, toVendorOverviewShipment } from './vendor-profile.dto.js';
import type {
  Period,
  VendorOverviewRepository,
} from './vendor-profile.overview.repository.js';
import type { VendorProfileRepository } from './vendor-profile.repository.js';
import type { VendorOverviewResponse } from './vendor-profile.schema.js';

/** Rows per home-page list; the total beside it is what "View all (N)" shows. */
const RECENT_LIMIT = 5;

// Count-only calls to a module's list: its `total` is the whole answer, so fetch no rows.
const COUNT_ONLY = { limit: 0, offset: 0 } as const;

/** The calendar month containing `now`, in UTC, as a half-open window and its `YYYY-MM` label. */
const monthOf = (now: Date): Period & { label: string } => {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    from: new Date(Date.UTC(year, month, 1)),
    to: new Date(Date.UTC(year, month + 1, 1)),
    label: `${year}-${String(month + 1).padStart(2, '0')}`,
  };
};

const oneDecimal = (value: number): number => Math.round(value * 10) / 10;

/** A percentage to one decimal, or null when there was nothing to measure (0 of 0 is not 0%). */
const percent = (part: number, whole: number): number | null =>
  whole === 0 ? null : oneDecimal((part / whole) * 100);

/**
 * The vendor home page: one read summarising every vendor module with a live page.
 *
 * Reuse is the rule. Wherever a module already lists the thing being counted, the counter is
 * that list's `total` under the matching filter, and the recent rows are that list's first page
 * mapped by that module's own DTO — so the home page and the page it links to cannot disagree.
 * Only what no module answers (the open-order value, shipment counters, the vendor-wide shipment
 * list, and the month's quote, PO and payment figures) comes from the overview repository.
 *
 * Read-only, so no transaction: each read is independent and runs concurrently, and a counter
 * being a few milliseconds apart from its neighbour is harmless on a dashboard.
 */
export const createVendorOverviewService = (deps: {
  overviewRepo: VendorOverviewRepository;
  profileRepo: VendorProfileRepository;
  organizationsRepo: OrganizationsRepository;
  rfqRepo: RfqRepository;
  poPiRepo: PoPiRepository;
  ordersRepo: OrdersRepository;
  relationshipsRepo: RelationshipsRepository;
  orgInvitesRepo: OrgInvitesRepository;
  inventoryRepo: InventoryRepository;
  facilitiesRepo: FacilitiesRepository;
  log: Logger;
  now?: () => Date;
}) => {
  const {
    overviewRepo,
    profileRepo,
    organizationsRepo,
    rfqRepo,
    poPiRepo,
    ordersRepo,
    relationshipsRepo,
    orgInvitesRepo,
    // inventoryRepo, — see the note in `get`.
    facilitiesRepo,
    log,
    now = () => new Date(),
  } = deps;

  /**
   * The vendor header. An org that has never sent the onboarding form has no profile row, but
   * it is still a vendor with a name — so its stage reads `not_submitted` rather than a 404.
   */
  const vendorHeader = async (
    orgId: string,
  ): Promise<VendorOverviewResponse['vendor']> => {
    const found = await profileRepo.findByOrg(orgId);
    if (found) {
      return {
        orgName: found.orgName,
        vendorVerified: found.profile.vendorVerified,
        verificationStage: found.profile.verificationStage,
      };
    }
    // loadMembership already proved the org exists; a miss here is a deleted-mid-request race.
    const org = await organizationsRepo.findProfile(orgId);
    return {
      orgName: org?.name ?? '',
      vendorVerified: false,
      verificationStage: 'not_submitted',
    };
  };

  const get = async (orgId: string): Promise<VendorOverviewResponse> => {
    const startedAt = Date.now();
    const period = monthOf(now());
    const seller = { side: 'seller', orgId } as const;

    const [
      vendor,
      rfqsRecent,
      rfqsPending,
      rfqsSubmitted,
      posRecent,
      posPending,
      posAccepted,
      ordersRecent,
      openOrderValue,
      shipmentCounts,
      shipmentsRecent,
      customers,
      invitesPending,
      invitesOrgSelected,
      incomingInvites,
      // inventoryItems,
      // inventoryOutOfStock,
      plants,
      warehouses,
      quoteStats,
      poStats,
      paymentsReceived,
    ] = await Promise.all([
      vendorHeader(orgId),
      rfqRepo.listInboxForVendor(orgId, { sort: 'desc', limit: RECENT_LIMIT, offset: 0 }),
      rfqRepo.listInboxForVendor(orgId, {
        status: 'pending',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      rfqRepo.listInboxForVendor(orgId, {
        status: 'submitted',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      poPiRepo.listForVendor(orgId, { sort: 'desc', limit: RECENT_LIMIT, offset: 0 }),
      poPiRepo.listForVendor(orgId, { status: 'po_issued', sort: 'desc', ...COUNT_ONLY }),
      poPiRepo.listForVendor(orgId, {
        status: 'po_accepted',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      // Its total is also the "Active orders" counter: same scope, same `open` filter.
      ordersRepo.list({
        scope: seller,
        status: 'open',
        orderBy: 'updatedAt',
        limit: RECENT_LIMIT,
        offset: 0,
      }),
      overviewRepo.sumOpenOrderValue(orgId),
      overviewRepo.countShipments(orgId),
      overviewRepo.listRecentShipments(orgId, RECENT_LIMIT),
      relationshipsRepo.listPartners({ orgId, partnerSide: 'customer', ...COUNT_ONLY }),
      // Face-scoped like the sent-invites page: invites this org sent from its CUSTOMER face
      // (to vendors) are not part of the vendor's customer network.
      orgInvitesRepo.listSentInvites({
        inviterOrgId: orgId,
        inviteeRole: 'customer',
        status: 'pending',
        ...COUNT_ONLY,
      }),
      orgInvitesRepo.listSentInvites({
        inviterOrgId: orgId,
        inviteeRole: 'customer',
        status: 'org_selected',
        ...COUNT_ONLY,
      }),
      orgInvitesRepo.listIncoming({
        selectedOrgId: orgId,
        inviteeRole: 'vendor',
        ...COUNT_ONLY,
      }),
      // TEMPORARILY DISABLED: the shared dev database has another branch's inventory rework
      // applied (no `inventory_items.location`), so `inventoryRepo.list` fails there and would
      // 500 the whole overview. Restore these, the destructured names above and `stats.inventory`
      // below once that database matches main's schema again.
      // inventoryRepo.list(orgId, { sort: 'desc', ...COUNT_ONLY }),
      // // "Out of stock" is the inventory page's own `inStock=false` filter: no packaging holds any.
      // inventoryRepo.list(orgId, { inStock: false, sort: 'desc', ...COUNT_ONLY }),
      facilitiesRepo.listPlants(orgId, { status: 'active', sort: 'desc', ...COUNT_ONLY }),
      facilitiesRepo.listWarehouses(orgId, {
        status: 'active',
        sort: 'desc',
        ...COUNT_ONLY,
      }),
      overviewRepo.quoteStats(orgId, period),
      overviewRepo.poResponseStats(orgId, period),
      overviewRepo.sumPaidInstallments(orgId, period),
    ]);

    log.debug({ orgId, durationMs: Date.now() - startedAt }, 'vendor overview assembled');

    return {
      vendor,
      stats: {
        rfqs: {
          open: rfqsPending.total + rfqsSubmitted.total,
          needResponse: rfqsPending.total,
        },
        pos: { pending: posPending.total, piToIssue: posAccepted.total },
        orders: {
          active: ordersRecent.total,
          activeValue: openOrderValue,
          currency: DEFAULT_PAYMENT_CURRENCY,
        },
        shipments: shipmentCounts,
        customers: {
          active: customers.total,
          invitesPending: invitesPending.total + invitesOrgSelected.total,
          incomingInvites: incomingInvites.total,
        },
        // inventory: { items: inventoryItems.total, outOfStock: inventoryOutOfStock.total },
        inventory: null, // see the TEMPORARILY DISABLED note in the reads above
        locations: { plants: plants.total, warehouses: warehouses.total },
      },
      recentRfqs: { total: rfqsRecent.total, items: rfqsRecent.rows.map(toRfqInboxItem) },
      recentPos: { total: posRecent.total, items: posRecent.rows.map(toPoPiListItem) },
      recentOrders: {
        total: ordersRecent.total,
        items: ordersRecent.rows.map(toVendorOverviewOrder),
      },
      recentShipments: {
        total: shipmentsRecent.total,
        items: shipmentsRecent.rows.map(toVendorOverviewShipment),
      },
      performance: {
        period: period.label,
        quoteWinRate: percent(quoteStats.won, quoteStats.quoted),
        avgPoResponseHours:
          poStats.avgResponseHours === null ? null : oneDecimal(poStats.avgResponseHours),
        paymentsReceived,
        currency: DEFAULT_PAYMENT_CURRENCY,
      },
    };
  };

  return { get };
};

export type VendorOverviewService = ReturnType<typeof createVendorOverviewService>;
