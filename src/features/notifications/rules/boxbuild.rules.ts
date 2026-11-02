import type { BoxBuildStationStatus } from '../../../shared/constants/constants.js';
import type { BoxBuildSectionKey } from '../../boxbuild/boxbuild-sections/index.js';
import { emailLayout } from '../notifications.email.js';
import type {
  BoxBuildContext,
  BoxBuildEventType,
  ContextReader,
  EventOf,
  NotificationTarget,
  Participants,
  RuleEntry,
} from '../notifications.types.js';
import { orgCounterparty, rfqCounterparties } from './counterparty.js';
import { contextRule, plainRule } from './define.js';

/**
 * Who hears about each box build action, and what they're told. Submission goes to every vendor
 * the RFQ reached; every vendor action goes back to the customer. The rule names that side's org;
 * which of its members hear it is the event's recipient strategies' choice. The actor is
 * removed by the processor.
 *
 * Email works exactly like the inbox: every event emails unless Elecbits or the org switches
 * email off. Where a rule has no email of its own, the processor sends its title and body.
 */

// Type-only import of the section keys, so the Lambda bundle doesn't pull in the section forms'
// schemas — and a section added later fails to compile here until it has a label.
const SECTION_LABELS: Record<BoxBuildSectionKey, string> = {
  componentProcurement: 'Component Procurement',
  pcbFabrication: 'PCB Fabrication',
  pcbAssembly: 'PCB Assembly',
  firmware: 'Firmware',
  enclosure: 'Enclosure',
  productAssembly: 'Product Assembly',
  testingAndValidation: 'Testing and Validation',
  packagingAndLogistics: 'Packaging and Logistics',
};
// Looked up by the stored text key, which the type above can't vouch for.
const sectionLabels: ReadonlyMap<string, string> = new Map(
  Object.entries(SECTION_LABELS),
);
const labelOf = (key: string): string => sectionLabels.get(key) ?? key;

const STATUS_LABELS: Record<BoxBuildStationStatus, string> = {
  NOT_STARTED: 'not started',
  IN_PROGRESS: 'in progress',
  BLOCKED: 'blocked',
  COMPLETED: 'completed',
};

const REWORK_FIELD_LABELS: ReadonlyMap<string, string> = new Map([
  ['defectCategory', 'defect category'],
  ['severity', 'severity'],
  ['issueDescription', 'issue description'],
  ['rootCause', 'root cause'],
  ['reworkAction', 'rework action'],
  ['technician', 'technician'],
]);

const vendorName = (ctx: BoxBuildContext): string => ctx.vendorOrg?.name ?? 'The vendor';

const sectionName = (ctx: BoxBuildContext): string => {
  if (!ctx.section) return 'a section';
  const label = labelOf(ctx.section.key);
  return ctx.section.boardIndex === null
    ? label
    : `${label} (board ${ctx.section.boardIndex})`;
};

const customerSide = (ctx: BoxBuildContext) =>
  orgCounterparty(ctx.customerOrg.id, 'customer');

/** The customer's participants: who created the project, and who last edited the section the
 *  event is about. */
const customerParticipants = (ctx: BoxBuildContext): Participants => ({
  counterparty: [ctx.creatorMembershipId, ctx.sectionEditorMembershipId].filter(
    (id): id is string => id !== null,
  ),
});

const reviewTarget = (projectId: string): NotificationTarget => ({
  kind: 'boxbuild_review',
  id: projectId,
  projectId,
});
const productionTarget = (projectId: string): NotificationTarget => ({
  kind: 'boxbuild_production',
  id: projectId,
  projectId,
});

/** Every vendor-side event loads the same context: the parties, the project, and the section
 *  when the payload names one. */
const loadContext = (
  payload: { projectId: string; vendorOrgId: string; sectionId?: string },
  reader: ContextReader,
) =>
  reader.findBoxBuildContext({
    projectId: payload.projectId,
    vendorOrgId: payload.vendorOrgId,
    sectionId: payload.sectionId ?? null,
  });

export const boxbuildRules: { [T in BoxBuildEventType]: RuleEntry<EventOf<T>> } = {
  'boxbuild.requirements_submitted': plainRule({
    notificationType: 'info',
    hasHyperlink: true,
    counterparties: ({ payload }) => rfqCounterparties(payload.projectId),
    render: ({ payload: p }) => ({
      title: `${p.customerOrg.name} submitted box build requirements for ${p.projectName}`,
      body: 'Review each section and approve it or ask for changes.',
      target: reviewTarget(p.projectId),
      email: emailLayout({
        subject: `Box build requirements for ${p.projectName} from ${p.customerOrg.name}`,
        lines: [
          `${p.customerOrg.name} has submitted the box build requirements for ${p.projectName}.`,
        ],
        action: 'open the project to review its requirements',
      }),
    }),
  }),

  'boxbuild.section_approved': contextRule({
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} approved ${sectionName(ctx)} on ${ctx.projectName}`,
      body: 'No changes are needed to this section.',
      target: reviewTarget(p.projectId),
      email: null,
    }),
  }),

  'boxbuild.all_sections_approved': contextRule({
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} approved all requirements for ${ctx.projectName}`,
      body: `All ${p.sections} sections are approved.`,
      target: reviewTarget(p.projectId),
      email: emailLayout({
        subject: `${ctx.projectName}: all requirements approved by ${vendorName(ctx)}`,
        lines: [
          `${vendorName(ctx)} has approved all ${p.sections} sections of the box build ` +
            `requirements for ${ctx.projectName}.`,
        ],
        action: 'open the project to follow it',
      }),
    }),
  }),

  'boxbuild.section_rejected': contextRule({
    notificationType: 'warning',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} rejected ${sectionName(ctx)} on ${ctx.projectName}`,
      body: `Reason: ${p.note}`,
      target: reviewTarget(p.projectId),
      email: emailLayout({
        subject: `${ctx.projectName}: ${sectionName(ctx)} rejected by ${vendorName(ctx)}`,
        lines: [
          `${vendorName(ctx)} has rejected ${sectionName(ctx)} of the box build requirements ` +
            `for ${ctx.projectName}.`,
          `Reason: ${p.note}`,
        ],
        action: 'open the project to see the review',
      }),
    }),
  }),

  'boxbuild.section_changes_requested': contextRule({
    notificationType: 'warning',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} asked for changes to ${sectionName(ctx)} on ${ctx.projectName}`,
      body: p.note,
      target: reviewTarget(p.projectId),
      email: emailLayout({
        subject: `${ctx.projectName}: changes requested to ${sectionName(ctx)}`,
        lines: [
          `${vendorName(ctx)} has asked for changes to ${sectionName(ctx)} of the box build ` +
            `requirements for ${ctx.projectName}.`,
          `Their request: ${p.note}`,
        ],
        action: 'open the project to update the section',
      }),
    }),
  }),

  'boxbuild.all_sections_sent_back': contextRule({
    notificationType: 'warning',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} sent all requirements for ${ctx.projectName} back for changes`,
      body: `All ${p.sections} sections need another pass.`,
      target: reviewTarget(p.projectId),
      email: emailLayout({
        subject: `${ctx.projectName}: requirements sent back by ${vendorName(ctx)}`,
        lines: [
          `${vendorName(ctx)} has sent all ${p.sections} sections of the box build ` +
            `requirements for ${ctx.projectName} back for changes.`,
        ],
        action: 'open the project to revise the requirements',
      }),
    }),
  }),

  'boxbuild.stage_started': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} started ${labelOf(p.stage)} for ${ctx.projectName}`,
      body: p.note ?? 'Follow its progress on the production dashboard.',
      target: productionTarget(p.projectId),
      email: null,
    }),
  }),

  'boxbuild.stage_completed': contextRule({
    notificationType: 'success',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title: `${vendorName(ctx)} completed ${labelOf(p.stage)} for ${ctx.projectName}`,
      body: p.note ?? 'Follow the next stage on the production dashboard.',
      target: productionTarget(p.projectId),
      email: emailLayout({
        subject: `${ctx.projectName}: ${labelOf(p.stage)} completed`,
        lines: [
          `${vendorName(ctx)} has completed ${labelOf(p.stage)} for ${ctx.projectName}.`,
          ...(p.note ? [`Note: ${p.note}`] : []),
        ],
        action: 'open the production dashboard to follow it',
      }),
    }),
  }),

  'boxbuild.stage_status_set': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => ({
      title:
        `${vendorName(ctx)} marked ${labelOf(p.stage)} ${STATUS_LABELS[p.status]} ` +
        `for ${ctx.projectName}`,
      body: p.note ?? 'Follow its progress on the production dashboard.',
      target: productionTarget(p.projectId),
      email: null,
    }),
  }),

  'boxbuild.rework_updated': contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: ({ payload }, reader) => loadContext(payload, reader),
    counterparties: (_event, ctx) => customerSide(ctx),
    participants: (_event, ctx) => customerParticipants(ctx),
    render: ({ payload: p }, ctx) => {
      const unit = p.serialNumber ? `unit ${p.serialNumber}` : 'a unit';
      const fields = p.changedFields.map((f) => REWORK_FIELD_LABELS.get(f) ?? f);
      return {
        title: p.status
          ? `Rework on ${unit} for ${ctx.projectName} is now ${p.status.toLowerCase().replace('_', ' ')}`
          : `${vendorName(ctx)} updated the rework on ${unit} for ${ctx.projectName}`,
        body:
          fields.length > 0
            ? `Updated: ${fields.join(', ')}.`
            : 'Follow it on the production dashboard.',
        target: productionTarget(p.projectId),
        email: null,
      };
    },
  }),
};
