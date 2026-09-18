import { PORTAL_TYPES } from '../../shared/constants/constants.js';
import { roleNameSchema } from '../permissions/permissions.schema.js';
import { z } from '../../shared/zod.js';

/** A member of an org (a membership joined to its user), as the owner's roster shows it. */
export const orgMemberSchema = z
  .object({
    membershipId: z.string().uuid(),
    // Free text the owner typed. A LABEL: what this member can do lives in their groups and
    // inline grants, not in this string.
    role: z.string(),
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

/** Change a member's role to `admin`, `member` or a custom label. The name is a label only,
 *  so this changes nothing about their access — that is `PUT .../access`. `owner` is rejected:
 *  it is reachable only through the make-owner (transfer) action. */
export const updateMemberRoleSchema = z
  .object({ role: roleNameSchema })
  .strict()
  .openapi('UpdateMemberRole');

export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;
