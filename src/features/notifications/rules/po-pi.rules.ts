import type { PortalType } from '../../../shared/constants/constants.js';
import {
  PERMISSIONS,
  type PermissionKey,
} from '../../../shared/constants/permissions.js';
import { emailLayout } from '../notifications.email.js';
import type {
  EventOf,
  NotificationTarget,
  PoPiEventPayload,
  PoPiEventType,
  RecipientSpec,
  RuleEntry,
} from '../notifications.types.js';
import { plainRule } from './define.js';

/**
 * Who hears about each PO/PI transition, and what they're told. Each goes to the OTHER side —
 * the party that now has to act, or that is waiting on the outcome — gated by the permission
 * that side's own routes use for it, so a notification never points someone at a page they
 * can't open. The actor is removed by the processor, not here.
 *
 * Email is opt-in (`sendEmail`), and every PO/PI transition opts in: each one is a commercial
 * step the other side should hear about outside the app, not only the ones they must act on.
 */

const holders = (
  orgId: string,
  portalType: PortalType,
  key: PermissionKey,
): RecipientSpec[] => [{ kind: 'permission', orgId, portalType, key }];

const customerSide = (p: PoPiEventPayload, key: PermissionKey) =>
  holders(p.customerOrg.id, 'customer', key);
const vendorSide = (p: PoPiEventPayload, key: PermissionKey) =>
  holders(p.vendorOrg.id, 'vendor', key);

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
    sendEmail: true,
    notificationType: 'info',
    hasHyperlink: true,
    recipients: ({ payload }) => vendorSide(payload, PERMISSIONS.PO.RESPOND),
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
    sendEmail: true,
    notificationType: 'success',
    hasHyperlink: true,
    recipients: ({ payload }) => customerSide(payload, PERMISSIONS.PO.VIEW),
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
    sendEmail: true,
    notificationType: 'warning',
    hasHyperlink: true,
    recipients: ({ payload }) => customerSide(payload, PERMISSIONS.PO.VIEW),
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
    sendEmail: true,
    notificationType: 'info',
    hasHyperlink: true,
    recipients: ({ payload }) => customerSide(payload, PERMISSIONS.PI.RESPOND),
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
    sendEmail: true,
    notificationType: 'success',
    hasHyperlink: true,
    recipients: ({ payload }) => vendorSide(payload, PERMISSIONS.PO.VIEW),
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
    sendEmail: true,
    notificationType: 'warning',
    hasHyperlink: true,
    recipients: ({ payload }) => vendorSide(payload, PERMISSIONS.PO.VIEW),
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
