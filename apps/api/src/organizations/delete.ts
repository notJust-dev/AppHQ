import { setTimeout as sleep } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import type { Db, Sql } from '../db/client.js'
import {
  apps,
  assets,
  connections,
  invitation,
  member,
  metricDaily,
  organization,
  postSnapshots,
  posts,
  replyTemplates,
  reviewSettings,
  reviews,
  session,
  syncRuns,
} from '../db/schema.js'
import type { Secrets } from '../lib/crypto.js'
import { revokeEvery } from '../services/disconnect.js'
import { withOrganizationLock } from '../sync/runner.js'
import { DASHBOARD_ORGANIZATION_SLUG } from './dashboard.js'
import { scopeFor, type Tx } from './scope.js'

/**
 * Deleting an organization, with everything it holds: an owner asks for it in Settings, or the
 * last member deletes their account (auth/delete-account.ts). It can't be undone. Nothing on the
 * platforms themselves is deleted; AppHQ's access to them is revoked, best effort.
 */

/** A refusal in the person's words: the dashboard shows the message as it is. */
export class DeletionRefused extends Error {}

export interface DeletionDeps {
  db: Db
  sql: Sql
  secrets: Secrets
  /** Stand-ins for the providers and their settings in tests. */
  fetch?: typeof fetch
  env?: NodeJS.ProcessEnv
  /** How long to wait for a running sync to finish before giving up; a minute by default. */
  lockWaitMs?: number
}

export interface DeletionResult {
  /**
   * The providers that did not confirm that AppHQ's access is gone, each once, so the dashboard
   * can say where to remove it by hand.
   */
  unconfirmed: string[]
}

/**
 * Every table whose rows belong to an organization, in an order that deletes children first.
 * Must name every table of `TENANT_TABLES` (tenancy.ts); a test checks that none is left out.
 */
const DATA_TABLES = [postSnapshots, metricDaily, posts, reviews, reviewSettings, replyTemplates, syncRuns, assets, connections, apps] as const

/**
 * The organization the dashboard password opens is never deleted here: it is the server's own,
 * whoever runs it owns that data, and the password dashboard stops working without it.
 */
export const DASHBOARD_ORGANIZATION_REFUSAL =
  'This is the organization the dashboard password opens, so it can’t be deleted here. Whoever runs this server can delete its data.'

/** Deletes one organization and everything in it; see `holdingLocks` and `removeOrganization`. */
export async function deleteOrganization(deps: DeletionDeps, organizationId: string): Promise<DeletionResult> {
  const [found] = await deps.db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, organizationId))
  if (!found) throw new DeletionRefused('This organization no longer exists.')
  if (found.slug === DASHBOARD_ORGANIZATION_SLUG) throw new DeletionRefused(DASHBOARD_ORGANIZATION_REFUSAL)

  return holdingLocks(deps, [organizationId], async () => {
    const unconfirmed = await revokeAccess(deps, organizationId)
    await deps.db.transaction((tx) => removeOrganization(tx, organizationId))
    return { unconfirmed }
  })
}

/**
 * Asks each provider to take back AppHQ's access to the organization's accounts, best effort,
 * and returns the providers that did not confirm it. A provider's failure never throws. Runs
 * before the deletion, which takes the credentials with it, and outside any transaction: it
 * waits on the providers.
 */
export async function revokeAccess(deps: DeletionDeps, organizationId: string): Promise<string[]> {
  const scope = scopeFor(deps.db, organizationId)
  const rows = await scope.run((tx) => tx.select().from(connections).where(eq(connections.organizationId, organizationId)))
  const results = await revokeEvery({ ...scope, secrets: deps.secrets, fetch: deps.fetch, env: deps.env }, rows)
  return [...new Set(results.filter((result) => result.revocation === 'unconfirmed').map((result) => result.provider))]
}

/**
 * Deletes, in the caller's transaction, every row the organization holds in every organization
 * table, its invitations and memberships, and the organization itself. Sessions that worked in it
 * forget it, so each person's next request picks another organization of theirs, as for someone
 * who was removed (trpc/init.ts).
 *
 * It runs as the login user, not the tenant role: the organization and member tables are beyond
 * that role. Row-level security still holds the data deletes to this organization.
 */
export async function removeOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx.execute(sql`select set_config('app.organization_id', ${organizationId}, true)`)
  for (const table of DATA_TABLES) await tx.delete(table).where(eq(table.organizationId, organizationId))
  await tx.execute(sql`select set_config('app.organization_id', '', true)`)

  await tx.update(session).set({ activeOrganizationId: null }).where(eq(session.activeOrganizationId, organizationId))
  await tx.delete(invitation).where(eq(invitation.organizationId, organizationId))
  await tx.delete(member).where(eq(member.organizationId, organizationId))
  await tx.delete(organization).where(eq(organization.id, organizationId))
}

const LOCK_WAIT_MS = 60_000
const LOCK_RETRY_MS = 1_000

/**
 * Runs `work` while holding the sync lock of each organization, so neither a sync nor the daily
 * housekeeping writes into one while it is revoked and deleted. A running sync is waited for,
 * up to a minute; then the person is told to try again.
 */
export async function holdingLocks<T>(deps: DeletionDeps, organizationIds: string[], work: () => Promise<T>): Promise<T> {
  const [first, ...rest] = organizationIds
  if (first === undefined) return work()
  const deadline = Date.now() + (deps.lockWaitMs ?? LOCK_WAIT_MS)
  for (;;) {
    const outcome = await withOrganizationLock(deps.sql, first, () => holdingLocks(deps, rest, work))
    if (outcome.locked) return outcome.result
    if (Date.now() >= deadline) {
      throw new DeletionRefused('A sync is running in this organization. Try again in a few minutes.')
    }
    await sleep(LOCK_RETRY_MS)
  }
}

/** Whether the organization still exists; the scheduled walks skip one deleted on their way. */
export async function organizationExists(db: Db, organizationId: string): Promise<boolean> {
  const [found] = await db.select({ id: organization.id }).from(organization).where(eq(organization.id, organizationId))
  return found !== undefined
}
