import { and, eq, inArray, ne, or, sql } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { account, invitation, member, organization, session, user, verification, waitlist } from '../db/schema.js'
import { DASHBOARD_ORGANIZATION_SLUG } from '../organizations/dashboard.js'
import {
  DeletionRefused,
  holdingLocks,
  removeOrganization,
  revokeAccess,
  type DeletionDeps,
  type DeletionResult,
} from '../organizations/delete.js'
import type { Tx } from '../organizations/scope.js'
import { roleOf } from './accounts.js'

/**
 * A person deleting their own sign-in account. Better Auth's own deletion (`deleteUser`) is not
 * used: it asks for a sign-in less than a day old, which someone who signs in with Google or
 * GitHub can only give by signing in again, and it deletes the user, sign-in methods and
 * sessions only. Here everything goes in one transaction, the organizations the person alone
 * belongs to included.
 */

export interface DeletionPlan {
  /** Organizations the person alone belongs to: deleted with everything in them. */
  deletes: { id: string; name: string }[]
  /** Organizations with other members: the person's membership goes, the organization stays. */
  leaves: { id: string; name: string }[]
  /** Why the account can't be deleted yet, in the person's words; null when it can. */
  refused: string | null
}

/** What deleting this person's account would do, as the confirmation tells them before they confirm. */
export async function deletionPlan(db: Db | Tx, userId: string): Promise<DeletionPlan> {
  const own = await db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(member.createdAt)
  const others =
    own.length === 0
      ? []
      : await db
          .select({ organizationId: member.organizationId, role: member.role })
          .from(member)
          .where(and(inArray(member.organizationId, own.map((row) => row.id)), ne(member.userId, userId)))

  const plan: DeletionPlan = { deletes: [], leaves: [], refused: null }
  for (const row of own) {
    const rest = others.filter((other) => other.organizationId === row.id)
    if (rest.length === 0) {
      // Its data has nobody else to belong to; see DASHBOARD_ORGANIZATION_REFUSAL for this one.
      if (row.slug === DASHBOARD_ORGANIZATION_SLUG) {
        plan.refused ??= `You are the only member of “${row.name}”, the organization the dashboard password opens, which can’t be deleted here. Make someone else a member of it first, or ask whoever runs this server.`
      }
      plan.deletes.push({ id: row.id, name: row.name })
    } else if (roleOf(row.role) === 'owner' && !rest.some((other) => roleOf(other.role) === 'owner')) {
      plan.refused ??= `You are the only owner of “${row.name}”, which has other members. Make someone else an owner, or delete the organization, first.`
      plan.leaves.push({ id: row.id, name: row.name })
    } else {
      plan.leaves.push({ id: row.id, name: row.name })
    }
  }
  return plan
}

const sameIds = (a: { id: string }[], b: { id: string }[]) =>
  a.length === b.length && a.every((row) => b.some((other) => other.id === row.id))

/**
 * Deletes the person's account and everything stored about them: the organizations they alone
 * belong to, as an owner deleting them would (with the revocations), their other memberships,
 * invitations to their address, pending codes and reset links, sessions, sign-in methods, the
 * user row, and their waitlist entry with its answers. Invitations they sent go with the user row.
 *
 * `signUpCodeIdentifier` is where a sign-up code for their address would be stored (email.ts).
 */
export async function deleteOwnAccount(
  deps: DeletionDeps & { signUpCodeIdentifier: (email: string) => string },
  person: { id: string; email: string },
): Promise<DeletionResult & { deletedOrganizations: string[] }> {
  const plan = await deletionPlan(deps.db, person.id)
  if (plan.refused) throw new DeletionRefused(plan.refused)
  const email = person.email.toLowerCase()

  return holdingLocks(deps, plan.deletes.map((row) => row.id), async () => {
    const unconfirmed = new Set<string>()
    for (const { id } of plan.deletes) for (const provider of await revokeAccess(deps, id)) unconfirmed.add(provider)

    await deps.db.transaction(async (tx) => {
      // The memberships are read again, locked: someone who joined meanwhile keeps the organization.
      await tx.select({ id: member.id }).from(member).where(eq(member.userId, person.id)).for('update')
      const now = await deletionPlan(tx, person.id)
      if (now.refused || !sameIds(now.deletes, plan.deletes)) {
        throw new DeletionRefused('Your organizations changed meanwhile. Look again, then delete your account.')
      }
      for (const { id } of plan.deletes) await removeOrganization(tx, id)

      await tx.delete(member).where(eq(member.userId, person.id))
      await tx.delete(invitation).where(eq(sql`lower(${invitation.email})`, email))
      // Reset links and deletion tokens hold the user's id; a sign-up code, a keyed hash of the address.
      await tx
        .delete(verification)
        .where(or(eq(verification.value, person.id), eq(verification.identifier, deps.signUpCodeIdentifier(email))))
      await tx.delete(session).where(eq(session.userId, person.id))
      await tx.delete(account).where(eq(account.userId, person.id))
      await tx.delete(user).where(eq(user.id, person.id))
      await tx.delete(waitlist).where(eq(waitlist.email, email))
    })
    return { unconfirmed: [...unconfirmed], deletedOrganizations: plan.deletes.map((row) => row.name) }
  })
}
