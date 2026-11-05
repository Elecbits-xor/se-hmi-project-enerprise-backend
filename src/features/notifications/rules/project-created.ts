import { env } from '../../../config/env.js';
import type { ProjectType } from '../../../shared/constants/constants.js';
import {
  projectCreatedAlertEmail,
  projectCreatedEmail,
  serviceName,
} from '../emails/project.emails.js';
import type { EventActor, RuleEntry } from '../notifications.types.js';
import { contextRule } from './define.js';
import { projectTarget } from './project.helpers.js';

/**
 * The one `<service>.project_created` rule all four services share. It goes to the creator's own
 * side — the strategies pick the creator (`self`) and their teammates — with the creator's
 * confirmation as its email, and the new-project alert as its fixed-address email. No
 * counterparty: the project's vendor is not told at creation.
 */

// The customer portal's page for a new project. A box build opens on requirement gathering,
// which is where it stays until its requirements are submitted.
const CUSTOMER_PATHS: Record<ProjectType, (projectId: string) => string> = {
  component_sourcing: (id) => `/projects/sourcing/${id}`,
  pcb_assembly: (id) => `/projects/assembly/${id}`,
  pcb_fabrication: (id) => `/projects/fabrication/${id}`,
  boxbuild: (id) => `/boxbuild/project/${id}`,
};

// Where the alert's reader opens it: the vendor portal's view of a shared project. A box build is
// not shared until its requirements are submitted, so its alert opens the app instead.
const alertLink = (type: ProjectType, projectId: string): string =>
  type === 'boxbuild' ? env.appUrl : `${env.appUrl}/vendor/rfq/projects/${projectId}`;

type ProjectCreatedEvent = {
  actor: EventActor;
  occurredAt: string;
  payload: { projectId: string };
};

export const projectCreatedRule = <E extends ProjectCreatedEvent>(): RuleEntry<E> =>
  contextRule({
    notificationType: 'info',
    hasHyperlink: true,
    load: async ({ payload, actor }, reader) => {
      const [project, creator] = await Promise.all([
        reader.findProjectParties({ projectId: payload.projectId, orgId: null }),
        reader.findMemberContact(actor.membershipId),
      ]);
      return project ? { ...project, creator } : null;
    },
    counterparties: () => [],
    render: ({ payload, occurredAt }, ctx) => {
      const service = ctx.projectType;
      // The creator's membership can be gone by now; the project still is, so fall back.
      const creatorName = ctx.creator?.fullName ?? ctx.creator?.email;
      return {
        title: `New ${serviceName(service)} project: ${ctx.projectName}`,
        body: `Created by ${creatorName ?? 'a teammate'}.`,
        target: projectTarget(payload.projectId),
        email: projectCreatedEmail({
          clientName: creatorName ?? 'there',
          service,
          projectName: ctx.projectName,
          link: `${env.appUrl}${CUSTOMER_PATHS[service](payload.projectId)}`,
        }),
        fixedEmail: projectCreatedAlertEmail({
          clientName: ctx.creator?.fullName ?? 'Unknown',
          clientEmail: ctx.creator?.email ?? 'Unknown',
          orgName: ctx.customerOrg.name,
          service,
          projectName: ctx.projectName,
          createdAt: new Date(occurredAt),
          link: alertLink(service, payload.projectId),
        }),
      };
    },
  });
