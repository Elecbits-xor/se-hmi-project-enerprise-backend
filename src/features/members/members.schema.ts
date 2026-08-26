import { PORTAL_TYPES, ROLES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/** A member of an org (a membership joined to its user), as the owner's roster shows it. */
export const orgMemberSchema = z
  .object({
    membershipId: z.string().uuid(),
    role: z.enum(ROLES),
    portalType: z.enum(PORTAL_TYPES),
    user: z.object({
      id: z.string().uuid(),
      name: z.string().nullable(),
      email: z.string().email(),
      // The person's ACCOUNT status (users.is_active) — whether the identity still exists on the
      // platform, shared across every org they belong to. NOT a per-membership flag: removing a
      // member from this org deletes the membership row, so a removed member drops out of the
      // list rather than showing false.
      isActive: z.boolean(),
    }),
    createdAt: z.string().datetime(),
  })
  .openapi('OrgMember');

export type OrgMember = z.infer<typeof orgMemberSchema>;

/** Change a member's role. Any role is assignable (multiple owners are allowed); the
 *  last-owner guard is enforced server-side. */
export const updateMemberRoleSchema = z
  .object({ role: z.enum(ROLES) })
  .strict()
  .openapi('UpdateMemberRole');

export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
