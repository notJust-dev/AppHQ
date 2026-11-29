import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assignAsset, setIgnored } from '../assets/store.js'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, assets, connections, metricDaily } from '../db/schema.js'
import type { Scope } from '../organizations/scope.js'
import { testDatabaseUrl } from '../test/database.js'
import { defaultScope } from '../test/organizations.js'
import { upsertMetrics } from './upsert.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

/**
 * An Instagram account with stored numbers moves from one app to another: its numbers go with it,
 * nothing is counted on both apps, and the other accounts' numbers stay where they are.
 */
describe.skipIf(!url)('moving an account moves its daily numbers, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  let scope: Scope
  const run = randomUUID().slice(0, 8)
  const from = randomUUID()
  const to = randomUUID()
  const ids = { moving: '', staying: '', assetMoving: '' }

  /** Total of each app's Instagram numbers, by app. */
  const totals = async () => {
    const rows = await db
      .select({ appId: metricDaily.appId, value: metricDaily.value })
      .from(metricDaily)
      .where(and(inArray(metricDaily.appId, [from, to]), eq(metricDaily.source, 'instagram')))
    const sum = (appId: string) => rows.filter((row) => row.appId === appId).reduce((total, row) => total + row.value, 0)
    return { from: sum(from), to: sum(to) }
  }
  /** Where the moving account's rows are. */
  const movingRows = () =>
    db
      .select({ appId: metricDaily.appId, date: metricDaily.date, value: metricDaily.value })
      .from(metricDaily)
      .where(eq(metricDaily.connectionId, ids.moving))
      .orderBy(asc(metricDaily.date))

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await defaultScope(db)
    const { organizationId } = scope
    await db.insert(apps).values([
      { organizationId, id: from, name: 'Moved From' },
      { organizationId, id: to, name: 'Moved To' },
    ])
    for (const key of ['moving', 'staying'] as const) {
      const [made] = await db
        .insert(connections)
        .values({ organizationId, provider: 'instagram', externalAccountId: `ig-${key}-${run}` })
        .returning({ id: connections.id })
      ids[key] = made!.id
      const [asset] = await db
        .insert(assets)
        .values({ organizationId, kind: 'instagram_account', externalId: `ig-${key}-${run}`, name: key, appId: from, connectionId: made!.id })
        .returning({ id: assets.id })
      if (key === 'moving') ids.assetMoving = asset!.id
    }
    await upsertMetrics(scope, [
      { appId: from, connectionId: ids.moving, date: '2026-11-01', source: 'instagram', metric: 'views', value: 10 },
      { appId: from, connectionId: ids.moving, date: '2026-11-02', source: 'instagram', metric: 'views', value: 20 },
      { appId: from, connectionId: ids.staying, date: '2026-11-01', source: 'instagram', metric: 'views', value: 5 },
      // Sums of several accounts, stored before numbers were kept per account: they stay put.
      { appId: from, date: '2026-10-01', source: 'instagram', metric: 'views', value: 100 },
      { appId: to, date: '2026-10-01', source: 'instagram', metric: 'views', value: 1000 },
      // A stale row of the moving account already on the new app, for a day it is moving too.
      { appId: to, connectionId: ids.moving, date: '2026-11-02', source: 'instagram', metric: 'views', value: 999 },
    ])
  })

  afterAll(async () => {
    await db.delete(assets).where(inArray(assets.connectionId, [ids.moving, ids.staying]))
    await db.delete(apps).where(inArray(apps.id, [from, to]))
    await db.delete(connections).where(inArray(connections.id, [ids.moving, ids.staying]))
    await sql.end({ timeout: 5 })
  })

  it('moves nothing when the account is only taken off its app', async () => {
    const before = await movingRows()
    await assignAsset(scope, { assetId: ids.assetMoving, appId: null })
    expect(await movingRows()).toEqual(before)
  })

  it('moves the account’s rows to its new app, the moved row replacing one already there', async () => {
    await assignAsset(scope, { assetId: ids.assetMoving, appId: to })
    expect(await movingRows()).toEqual([
      { appId: to, date: '2026-11-01', value: 10 },
      { appId: to, date: '2026-11-02', value: 20 },
    ])
    // The old app loses exactly the account's 30, the new one gains them (its stale 999 is gone).
    expect(await totals()).toEqual({ from: 100 + 5, to: 1000 + 30 })
  })

  it('keeps the rows where they are when the account is ignored, and moves them when it goes elsewhere', async () => {
    await setIgnored(scope, [ids.assetMoving], true)
    expect(await totals()).toEqual({ from: 105, to: 1030 })
    await assignAsset(scope, { assetId: ids.assetMoving, appId: from })
    expect(await totals()).toEqual({ from: 135, to: 1000 })
  })
})
