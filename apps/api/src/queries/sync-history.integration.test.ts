import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, syncRuns } from '../db/schema.js'
import { scopeFor } from '../organizations/scope.js'
import { SCHEDULED } from '../sync/schedule.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import { getSyncSchedule, listSyncRuns } from './sync-history.js'

const HOUR = 3_600_000

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('sync history, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  let organizationId = ''
  let otherId = ''

  beforeAll(async () => {
    await runMigrations({ db, sql })
    const tag = randomUUID().slice(0, 8)
    organizationId = (await testOrganization(db, `sync-history-${tag}`)).organizationId
    otherId = (await testOrganization(db, `sync-history-other-${tag}`)).organizationId
  })
  afterAll(async () => {
    await removeTestOrganization(db, scopeFor(db, organizationId))
    await removeTestOrganization(db, scopeFor(db, otherId))
    await sql.end()
  })

  it('works out the next scheduled sync from the last one that finished', async () => {
    const scope = scopeFor(db, organizationId)
    // Start from no runs at all, whatever setting up the organization recorded.
    await db.delete(syncRuns).where(eq(syncRuns.organizationId, organizationId))
    expect(await getSyncSchedule(scope, 3)).toEqual({ everyHours: 3, last: null, nextAt: null })

    const okAt = new Date('2026-12-01T09:00:00Z')
    const failedAt = new Date('2026-12-01T10:00:00Z')
    await db.insert(syncRuns).values([
      { organizationId, source: SCHEDULED, status: 'ok', startedAt: okAt },
      { organizationId, source: SCHEDULED, status: 'error', error: 'Another sync was running', startedAt: failedAt },
    ])

    expect(await getSyncSchedule(scope, 3)).toEqual({
      everyHours: 3,
      last: { status: 'error', startedAt: failedAt.toISOString() },
      nextAt: new Date(okAt.getTime() + 3 * HOUR).toISOString(),
    })
    // Off: no next sync.
    expect((await getSyncSchedule(scope, 0)).nextAt).toBeNull()
  })

  it("lists one integration's runs, newest first, with the app's name, and nothing of another organization", async () => {
    const [app] = await db.insert(apps).values({ organizationId, name: 'Test App' }).returning({ id: apps.id })
    await db.insert(syncRuns).values([
      { organizationId, source: 'facebook', status: 'ok', rowsWritten: 12, startedAt: new Date('2026-12-02T08:00:00Z') },
      { organizationId, source: 'instagram', appId: app!.id, status: 'error', error: 'Token expired', startedAt: new Date('2026-12-02T09:00:00Z') },
      { organizationId, source: 'tiktok', status: 'ok', startedAt: new Date('2026-12-02T10:00:00Z') },
      { organizationId: otherId, source: 'facebook', status: 'ok', startedAt: new Date('2026-12-02T11:00:00Z') },
    ])

    const runs = await listSyncRuns(scopeFor(db, organizationId), { sources: ['facebook', 'instagram'], limit: 10 })
    expect(runs.map((run) => [run.source, run.appName, run.status, run.error])).toEqual([
      ['instagram', 'Test App', 'error', 'Token expired'],
      ['facebook', null, 'ok', null],
    ])
    expect(await listSyncRuns(scopeFor(db, organizationId), { sources: ['facebook', 'instagram'], limit: 1 })).toHaveLength(1)
  })
})
