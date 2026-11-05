import { toPlatformUser } from './users.dto.js';
import type { UserMembershipRow, UsersRepository } from './users.repository.js';
import type { ListPlatformUsersQuery, PlatformUserList } from './users.schema.js';

/**
 * Platform user directory service — the cross-tenant list of users and the orgs/faces they
 * hold. Gated to platform members by the route; the repo is injected by the controller.
 */
export const createUsersService = (deps: { repo: UsersRepository }) => {
  const { repo } = deps;

  /**
   * A page of users, each with every membership they hold. Paged by user, then the page's
   * memberships fetched in one query and grouped, so a user in many orgs is still one row.
   */
  const listUsers = async (query: ListPlatformUsersQuery): Promise<PlatformUserList> => {
    const { search, sort, limit, offset } = query;
    const { rows, total } = await repo.list({ search, sort, limit, offset });
    const membershipRows = await repo.listMemberships(rows.map((u) => u.id));

    const byUser = new Map<string, UserMembershipRow[]>();
    for (const m of membershipRows) {
      const list = byUser.get(m.userId);
      if (list) list.push(m);
      else byUser.set(m.userId, [m]);
    }

    return {
      users: rows.map((u) => toPlatformUser(u, byUser.get(u.id) ?? [])),
      pagination: { total, limit, offset },
    };
  };

  return { listUsers };
};

export type UsersService = ReturnType<typeof createUsersService>;
