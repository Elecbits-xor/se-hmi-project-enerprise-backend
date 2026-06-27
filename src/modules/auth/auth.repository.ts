import { eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { users } from '../../db/schema/index.js';

/**
 * Auth data access — the only place the auth module touches the database, and
 * always through the injected DbClient. Keeps `users` in step with Cognito.
 */
export type UserRow = typeof users.$inferSelect;

export class AuthRepository {
  constructor(private readonly db: DbClient) {}

  async findByEmail(email: string): Promise<UserRow | undefined> {
    const rows = await this.db.orm
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return rows[0];
  }

  /**
   * Create the user row for a fresh Cognito signup, or attach the Cognito sub to
   * a pre-existing row with the same email (e.g. one seeded by an admin). Idempotent.
   */
  async linkCognitoIdentity(input: {
    email: string;
    cognitoSub: string;
    fullName?: string;
  }): Promise<UserRow> {
    const rows = await this.db.orm
      .insert(users)
      .values({
        email: input.email,
        cognitoSub: input.cognitoSub,
        fullName: input.fullName,
      })
      .onConflictDoUpdate({
        target: users.email,
        set: { cognitoSub: input.cognitoSub, updatedAt: new Date() },
      })
      .returning();
    return rows[0];
  }

  /** Mark the email verified once Cognito confirms it. */
  async markEmailVerified(email: string): Promise<void> {
    await this.db.orm
      .update(users)
      .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
      .where(eq(users.email, email));
  }
}
