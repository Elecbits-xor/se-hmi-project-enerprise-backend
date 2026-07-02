import type { z } from 'zod';
import type {
  invitationAcceptResultSchema,
  invitationPreviewSchema,
  invitationSchema,
  invitationSignupResultSchema,
} from './invitations.schema.js';

/**
 * Invitation response types — inferred from the Zod schemas so types, runtime
 * shapes, and the OpenAPI docs share one definition.
 */
export type Invitation = z.infer<typeof invitationSchema>;
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;
export type InvitationAcceptResult = z.infer<typeof invitationAcceptResultSchema>;
export type InvitationSignupResult = z.infer<typeof invitationSignupResultSchema>;
