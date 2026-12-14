import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { getWorkspace } from '../modules/workspace.ts';

/** Finds an active external-identity user by email or provisions a workspace member. */
export async function findOrProvisionExternalUser(
  db: Db,
  identity: { email: string; name: string },
  options: { provision?: boolean } = {},
) {
  let user = (
    await db
      .select()
      .from(users)
      .where(and(eq(users.email, identity.email), isNull(users.deletedAt)))
      .limit(1)
  )[0];
  if (!user && options.provision !== false) {
    const workspace = await getWorkspace(db);
    if (!workspace) return null;
    const [created] = await db
      .insert(users)
      .values({
        email: identity.email,
        name: identity.name,
        locale: workspace.defaultLocale,
        workspaceRole: 'member',
      })
      .onConflictDoNothing()
      .returning();
    user =
      created ??
      (
        await db
          .select()
          .from(users)
          .where(and(eq(users.email, identity.email), isNull(users.deletedAt)))
          .limit(1)
      )[0];
  }
  return user?.isActive ? user : null;
}
