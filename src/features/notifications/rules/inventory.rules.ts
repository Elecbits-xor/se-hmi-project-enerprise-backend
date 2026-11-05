import type { EventOf, InventoryEventType, RuleEntry } from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { contextRule, plainRule } from './define.js';

/**
 * Who hears about inventory set-up and stock moves, and what they're told: the acting org's own
 * team, on whichever face it acted from. A facility's manager is its participant. A catalogue
 * request goes to Elecbits, a normal vendor counterparty: the rule loads its org id, and drops
 * the event where an environment has no Elecbits org.
 */

export const inventoryRules: { [T in InventoryEventType]: RuleEntry<EventOf<T>> } = {
  'facility.plant_created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload: p }) => ({
      myOrg: p.managerMembershipId ? [p.managerMembershipId] : [],
    }),
    render: ({ payload: p }) => ({
      title: `Plant ${p.code} added: ${p.name}`,
      body: 'Add its warehouses and storage next.',
      target: { kind: 'plant', id: p.facilityId },
      email: null,
    }),
  }),

  'facility.warehouse_created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload: p }) => ({
      myOrg: p.managerMembershipId ? [p.managerMembershipId] : [],
    }),
    render: ({ payload: p }) => ({
      title: `Warehouse ${p.code} added: ${p.name}`,
      body: 'Set up its storage locations to receive stock.',
      target: { kind: 'warehouse', id: p.facilityId },
      email: null,
    }),
  }),

  'inventory.item_created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Inventory item ${p.materialCode} added: ${p.name}`,
      body: 'It can now be stocked and reserved.',
      target: { kind: 'inventory_item', id: p.itemId },
      email: null,
    }),
  }),

  'stock.added': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Stock added${p.transactionNo ? ` (${p.transactionNo})` : ''}`,
      body: 'Put it away into storage.',
      target: { kind: 'stock_transaction', id: p.transactionId },
      email: null,
    }),
  }),

  'stock.putaway': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Stock put away${p.transactionNo ? ` (${p.transactionNo})` : ''}`,
      body: 'It is now in its storage locations.',
      target: { kind: 'stock_transaction', id: p.transactionId },
      email: null,
    }),
  }),

  'storage.bin_created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Storage bin ${p.binCode} added: ${p.name}`,
      body: 'Stock can now be put away into it.',
      target: { kind: 'storage_bin', id: p.binId },
      email: null,
    }),
  }),

  'catalogue.request_created': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: async ({ actor }, reader) => {
      const [elecbitsId, orgName] = await Promise.all([
        reader.findElecbitsOrgId(),
        reader.findOrgName(actor.orgId),
      ]);
      return elecbitsId ? { elecbitsId, orgName } : null;
    },
    counterparties: (_event, ctx) => orgCounterparty(ctx.elecbitsId, 'vendor'),
    render: ({ payload: p }, ctx) => ({
      title: `${ctx.orgName ?? 'An org'} asked for a new catalogue ${p.kind}: ${p.name}`,
      body: 'Review the request and approve or reject it.',
      target: { kind: 'catalogue_request', id: p.requestId },
      email: null,
    }),
  }),
};
