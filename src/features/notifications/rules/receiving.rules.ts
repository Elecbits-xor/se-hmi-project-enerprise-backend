import type { EventOf, ReceivingEventType, RuleEntry } from '../notifications.types.js';
import { plainRule } from './define.js';

/**
 * Who hears about receiving, and what they're told: the receiving org's own team — nothing here
 * concerns the vendor. No counterparty, so only the myOrg strategies reach anyone; a GRN's
 * creator is its participant when someone else issues or cancels it.
 */

const fromVendor = (vendorName: string | null) =>
  vendorName ? ` from ${vendorName}` : '';

export const receivingRules: { [T in ReceivingEventType]: RuleEntry<EventOf<T>> } = {
  'inward.created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Inward ${p.inwardNumber} booked${fromVendor(p.vendorName)}`,
      body: 'Check the goods in and raise a GRN.',
      target: { kind: 'inward', id: p.inwardId },
      email: null,
    }),
  }),

  'inward.discrepancy_recorded': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `Discrepancy ${p.discrepancyNumber} recorded on an inward`,
      body: `Category: ${p.category}. Review it before the goods are accepted.`,
      target: { kind: 'inward', id: p.inwardId },
      email: null,
    }),
  }),

  'grn.created': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: () => [],
    render: ({ payload: p }) => ({
      title: `GRN ${p.grnNumber} created${fromVendor(p.vendorName)}`,
      body: p.inwardNumber ? `Against inward ${p.inwardNumber}.` : 'Review and issue it.',
      target: { kind: 'grn', id: p.grnId },
      email: null,
    }),
  }),

  'grn.issued': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload: p }) => ({
      myOrg: p.createdByMembershipId ? [p.createdByMembershipId] : [],
    }),
    render: ({ payload: p }) => ({
      title: `GRN ${p.grnNumber} issued${fromVendor(p.vendorName)}`,
      body: 'Its goods can now go to inspection.',
      target: { kind: 'grn', id: p.grnId },
      email: null,
    }),
  }),

  'grn.cancelled': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: () => [],
    participants: ({ payload: p }) => ({
      myOrg: p.createdByMembershipId ? [p.createdByMembershipId] : [],
    }),
    render: ({ payload: p }) => ({
      title: `GRN ${p.grnNumber} cancelled`,
      body: `Reason: ${p.reason}`,
      target: { kind: 'grn', id: p.grnId },
      email: null,
    }),
  }),
};
