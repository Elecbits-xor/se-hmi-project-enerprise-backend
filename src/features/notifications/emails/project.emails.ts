import type { ProjectType } from '../../../shared/constants/constants.js';
import type { EmailContent } from '../notifications.types.js';
import { brandedEmail, formatIst } from './layout.js';

/**
 * The project-created emails (ported from platform-backend-v2's `projectCreatedHtml` and
 * `bomProjectCreatedToAdminHtml`): one confirmation for whoever created the project, and one
 * alert for the event's fixed addresses. One template each for all four services; only the
 * service's name and its next step differ.
 */

const SERVICES: Record<ProjectType, { name: string; nextStep: string }> = {
  component_sourcing: {
    name: 'Component Sourcing',
    nextStep: 'upload your BOM and documents',
  },
  pcb_fabrication: {
    name: 'PCB Fabrication',
    nextStep: 'upload your Gerber and design files',
  },
  pcb_assembly: {
    name: 'PCB Assembly',
    nextStep: 'upload your Gerbers, BOM and pick-and-place files',
  },
  boxbuild: {
    name: 'Box Build',
    nextStep: 'fill in your box build requirements and submit them',
  },
};

/** The service's display name, e.g. "PCB Assembly". */
export const serviceName = (service: ProjectType): string => SERVICES[service].name;

export const projectCreatedEmail = (p: {
  clientName: string;
  service: ProjectType;
  projectName: string;
  link: string;
}): EmailContent => {
  const { name, nextStep } = SERVICES[p.service];
  return brandedEmail({
    subject: `Your new ${name} project is ready - ${p.projectName}`,
    badge: 'PROJECT CREATED',
    heading: 'Your project is ready!',
    greeting: `Hi ${p.clientName},`,
    paragraphs: [
      `Your ${name} project "${p.projectName}" has been created on Elecbits XOR.`,
      `Next steps: ${nextStep}, confirm the quantity and timeline, and move to quotation.`,
    ],
    action: { label: 'Open Project Workspace', url: p.link },
  });
};

export const projectCreatedAlertEmail = (p: {
  clientName: string;
  clientEmail: string;
  orgName: string;
  service: ProjectType;
  projectName: string;
  createdAt: Date;
  link: string;
}): EmailContent => {
  const { name } = SERVICES[p.service];
  return brandedEmail({
    subject: `New ${name} project from ${p.orgName} - ${p.projectName}`,
    badge: 'NEW PROJECT',
    heading: 'A new project has been created.',
    paragraphs: ['Review it and assign the right team for this project.'],
    details: [
      { label: 'Client', value: p.clientName },
      { label: 'Client email', value: p.clientEmail },
      { label: 'Organization', value: p.orgName },
      { label: 'Project name', value: p.projectName },
      { label: 'Service', value: name },
      { label: 'Created on', value: formatIst(p.createdAt) },
    ],
    action: { label: 'Open Project', url: p.link },
    footnote: 'This is an automated alert from XOR. Do not reply to this email.',
  });
};
