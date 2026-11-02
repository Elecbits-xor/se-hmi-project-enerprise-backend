import { emailLayout } from '../notifications.email.js';
import type {
  EventOf,
  NotificationTarget,
  PoPiEventPayload,
  PoPiEventType,
  RuleEntry,
} from '../notifications.types.js';
import { orgCounterparty } from './counterparty.js';
import { plainRule } from './define.js';

/**
 * Who hears about each PO/PI transition, and what they're told. Each goes to the OTHER side —
 * the party that now has to act, or that is waiting on the outcome. The rule names that side's
 * org; which of its members hear it is the event's recipient strategies' choice. The actor is
 * removed by the processor, not here.
 *
 * Email works exactly like the inbox: every event emails unless Elecbits or the org switches
 * email off. Where a rule has no email of its own, the processor sends its title and body.
 */

const customerSide = (p: PoPiEventPayload) =>
  orgCounterparty(p.customerOrg.id, 'customer');
const vendorSide = (p: PoPiEventPayload) => orgCounterparty(p.vendorOrg.id, 'vendor');

const target = (p: PoPiEventPayload): NotificationTarget => ({
  kind: 'po_pi_agreement',
  id: p.agreementId,
  projectId: p.projectId,
});

// Numbers are allocated when each document is issued, so they are set by the events that name
// them; the fallback only covers agreements issued before numbering existed.
const poLabel = (p: PoPiEventPayload) => p.poNumber ?? 'PO';
const piLabel = (p: PoPiEventPayload) => p.piNumber ?? 'PI';

export const poPiRules: { [T in PoPiEventType]: RuleEntry<EventOf<T>> } = {
  'po.issued': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: ({ payload }) => vendorSide(payload),
    render: ({ payload: p }) => ({
      title: `New purchase order ${poLabel(p)} from ${p.customerOrg.name}`,
      body: 'Review it and accept or reject it.',
      target: target(p),
      email: emailLayout({
        subject: `New purchase order ${poLabel(p)} from ${p.customerOrg.name}`,
        lines: [`${p.customerOrg.name} has issued purchase order ${poLabel(p)} to you.`],
        action: 'open Purchase Orders to accept or reject it',
      }),
    }),
  }),

  'po.accepted': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: ({ payload }) => customerSide(payload),
    render: ({ payload: p }) => ({
      title: `${p.vendorOrg.name} accepted purchase order ${poLabel(p)}`,
      body: 'The vendor will issue a proforma invoice next.',
      target: target(p),
      email: emailLayout({
        subject: `Purchase order ${poLabel(p)} accepted by ${p.vendorOrg.name}`,
        lines: [
          `${p.vendorOrg.name} has accepted purchase order ${poLabel(p)}.`,
          'They will issue a proforma invoice next.',
        ],
        action: 'open Purchase Orders to follow it',
      }),
    }),
  }),

  'po.rejected': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: ({ payload }) => customerSide(payload),
    render: ({ payload: p }) => ({
      title: `${p.vendorOrg.name} rejected purchase order ${poLabel(p)}`,
      body: `Reason: ${p.rejectionNote}`,
      target: target(p),
      email: emailLayout({
        subject: `Purchase order ${poLabel(p)} rejected by ${p.vendorOrg.name}`,
        lines: [
          `${p.vendorOrg.name} has rejected purchase order ${poLabel(p)}.`,
          `Reason: ${p.rejectionNote}`,
        ],
        action: 'open Purchase Orders to revise and raise it again',
      }),
    }),
  }),

  'pi.issued': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: ({ payload }) => customerSide(payload),
    render: ({ payload: p }) => ({
      title: `${p.vendorOrg.name} issued proforma invoice ${piLabel(p)}`,
      body: `Against purchase order ${poLabel(p)}. Review it and accept or reject it.`,
      target: target(p),
      email: emailLayout({
        subject: `Proforma invoice ${piLabel(p)} from ${p.vendorOrg.name}`,
        lines: [
          `${p.vendorOrg.name} has issued proforma invoice ${piLabel(p)} against purchase ` +
            `order ${poLabel(p)}.`,
        ],
        action: 'open Purchase Orders to accept or reject it',
      }),
    }),
  }),

  'pi.accepted': plainRule({
    notificationType: 'success',
    hasHyperlink: true,
    counterparties: ({ payload }) => vendorSide(payload),
    render: ({ payload: p }) => ({
      title: `${p.customerOrg.name} accepted proforma invoice ${piLabel(p)}`,
      body: 'The order is confirmed.',
      target: target(p),
      email: emailLayout({
        subject: `Proforma invoice ${piLabel(p)} accepted by ${p.customerOrg.name}`,
        lines: [
          `${p.customerOrg.name} has accepted proforma invoice ${piLabel(p)}. The order is ` +
            'confirmed.',
        ],
        action: 'open Purchase Orders to follow it',
      }),
    }),
  }),

  'pi.rejected': plainRule({
    notificationType: 'warning',
    hasHyperlink: true,
    counterparties: ({ payload }) => vendorSide(payload),
    render: ({ payload: p }) => ({
      title: `${p.customerOrg.name} rejected proforma invoice ${piLabel(p)}`,
      body: `Reason: ${p.rejectionNote}`,
      target: target(p),
      email: emailLayout({
        subject: `Proforma invoice ${piLabel(p)} rejected by ${p.customerOrg.name}`,
        lines: [
          `${p.customerOrg.name} has rejected proforma invoice ${piLabel(p)}.`,
          `Reason: ${p.rejectionNote}`,
        ],
        action: 'open Purchase Orders to revise and issue it again',
      }),
    }),
  }),
};
