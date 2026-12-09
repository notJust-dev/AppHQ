import { eq } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { apps, assets, connections, organization, replyTemplates, reviewSettings, syncRuns } from '../db/schema.js'
import { SCHEDULED } from '../sync/schedule.js'
import { dashboardOrganization } from '../organizations/dashboard.js'
import { scopeFor, type Scope } from '../organizations/scope.js'

/**
 * Scopes run as the code does, under row-level security; the tests' own setup and checks use
 * the test database's login, a superuser that bypasses it.
 */

/** The organization migration 0011 makes, which the dashboard password works in. */
export async function defaultScope(db: Db): Promise<Scope> {
  return scopeFor(db, await dashboardOrganization(db)())
}

/** A second organization for tests, made once per slug and reused. Slugs are invented. */
export async function testOrganization(db: Db, slug: string): Promise<Scope> {
  const [found] = await db.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug))
  const id = found?.id ?? (await db.insert(organization).values({ name: `Test ${slug}`, slug }).returning({ id: organization.id }))[0]!.id
  const scope = scopeFor(db, id)
  await notDue(db, scope)
  return scope
}

/**
 * Records a scheduled sync that just finished, so a test elsewhere that syncs every organization
 * that is due (sync/schedule.ts) leaves this one alone for the next hour: no sync runs, rows or
 * locks of its own appear in it mid-test.
 */
export async function notDue(db: Db, scope: Scope) {
  await db.insert(syncRuns).values({ organizationId: scope.organizationId, source: SCHEDULED, status: 'ok', finishedAt: new Date() })
}

/**
 * Deletes everything a test organization holds, and the organization. Only for an organization
 * the test made for itself: never the default one, which other test files share.
 */
export async function removeTestOrganization(db: Db, scope: Scope) {
  const { organizationId } = scope
  await db.delete(syncRuns).where(eq(syncRuns.organizationId, organizationId))
  await db.delete(reviewSettings).where(eq(reviewSettings.organizationId, organizationId))
  await db.delete(replyTemplates).where(eq(replyTemplates.organizationId, organizationId))
  // Posts, their snapshots, daily numbers and reviews go with their apps.
  await db.delete(apps).where(eq(apps.organizationId, organizationId))
  await db.delete(assets).where(eq(assets.organizationId, organizationId))
  await db.delete(connections).where(eq(connections.organizationId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
}
