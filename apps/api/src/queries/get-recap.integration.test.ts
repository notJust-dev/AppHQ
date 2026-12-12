import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps } from '../db/schema.js'
import { eachDay, recapMonthFor, type IsoDate } from '../lib/dates.js'
import { upsertMetrics } from '../metrics/upsert.js'
import type { Scope } from '../organizations/scope.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import { loadRecap } from './get-recap.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

type Metric = Parameters<typeof upsertMetrics>[1][number]

/** One row a day over the days from `from` to `to`, with the value `value` gives for each day. */
const daily = (appId: string, source: string, metric: string, from: IsoDate, to: IsoDate, value: (day: IsoDate) => number): Metric[] =>
  eachDay({ from, to }).map((date) => ({ appId, date, source, metric, value: value(date) }))

const at = (day: string) => new Date(`${day}T12:00:00Z`)

describe.skipIf(!url)('Monthly recap, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const lumen = randomUUID()
  const pebble = randomUUID()
  const retired = randomUUID()
  const shared = randomUUID()
  let scope: Scope
  let small: Scope
  let empty: Scope

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `recap-${randomUUID().slice(0, 8)}`)
    small = await testOrganization(db, `recap-small-${randomUUID().slice(0, 8)}`)
    empty = await testOrganization(db, `recap-empty-${randomUUID().slice(0, 8)}`)
    const { organizationId } = scope
    await db.insert(apps).values([
      { organizationId, id: lumen, name: 'Lumen Notes', color: 'teal' },
      { organizationId, id: pebble, name: 'Pebble Run', color: 'pink' },
      { organizationId, id: retired, name: 'Retired Thing', isActive: false },
      { organizationId, id: shared, name: 'Shared accounts', kind: 'portfolio' },
    ])
    await upsertMetrics(scope, [
      // Lumen Notes earns from mid-June 2025: $10 a day, $20 a day in November 2026.
      ...daily(lumen, 'revenuecat', 'revenue', '2025-06-15', '2026-11-30', (day) => (day >= '2026-11-01' ? 20 : 10)),
      { appId: lumen, date: '2026-10-15', source: 'revenuecat', metric: 'mrr', value: 1100 },
      { appId: lumen, date: '2026-10-31', source: 'revenuecat', metric: 'mrr', value: 1200 },
      { appId: lumen, date: '2026-11-15', source: 'revenuecat', metric: 'mrr', value: 1400 },
      { appId: lumen, date: '2026-11-30', source: 'revenuecat', metric: 'mrr', value: 1500 },
      ...daily(lumen, 'revenuecat', 'trials', '2026-11-01', '2026-11-30', () => 10),
      ...daily(lumen, 'revenuecat', 'trial_conversions', '2026-11-01', '2026-11-30', () => 4),
      // Downloads from October; Google Play is four days behind at the start of December.
      ...daily(lumen, 'app_store', 'downloads', '2026-10-01', '2026-11-30', () => 100),
      ...daily(lumen, 'google_play', 'downloads', '2026-10-01', '2026-11-26', (day) => (day >= '2026-11-01' ? 60 : 50)),
      // Pebble Run's history starts on October 1.
      ...daily(pebble, 'revenuecat', 'revenue', '2026-10-01', '2026-11-30', () => 5),
      // An app that was removed counts nowhere.
      { appId: retired, date: '2026-11-05', source: 'revenuecat', metric: 'revenue', value: 1000 },
    ])

    // A small portfolio, earning from August 10.
    const tiny = randomUUID()
    await db.insert(apps).values({ organizationId: small.organizationId, id: tiny, name: 'Tiny Timer' })
    await upsertMetrics(small, daily(tiny, 'revenuecat', 'revenue', '2026-08-10', '2026-11-30', (day) => (day >= '2026-11-01' ? 2 : 1)))
  })

  afterAll(async () => {
    for (const each of [scope, small, empty]) await removeTestOrganization(db, each)
    await sql.end({ timeout: 5 })
  })

  const metric = (recap: Awaited<ReturnType<typeof loadRecap>>, key: string) => {
    const found = recap.headlines.find((entry) => entry.key === key)
    if (!found) throw new Error(`no ${key}`)
    return found
  }

  it('waits for a late source, and compares the days both months have', async () => {
    const recap = await loadRecap(scope, '2026-11', at('2026-12-01'))

    expect(recap.status).toEqual({ final: false, running: false, waitingFor: ['google_play'], finalBy: '2026-12-07' })
    expect(recap.covers).toEqual({ from: '2026-11-01', to: '2026-11-26' })

    const downloads = metric(recap, 'downloads')
    // Everything that has arrived: 30 App Store days and 26 Google Play days.
    expect(downloads.value).toBe(100 * 30 + 60 * 26)
    // Days 1 to 26 of both months.
    expect(downloads.compare).toEqual({
      current: 160 * 26,
      previous: 150 * 26,
      through: '2026-11-26',
      previousThrough: '2026-10-26',
    })
    expect(downloads.daily).toHaveLength(30)
    expect(downloads.daily[25]).toBe(160)
    expect(downloads.daily[26]).toBeNull()
  })

  it('compares whole months once a total is complete', async () => {
    const recap = await loadRecap(scope, '2026-11', at('2026-12-01'))
    const revenue = metric(recap, 'revenue')

    expect(revenue.value).toBe(20 * 30 + 5 * 30)
    expect(revenue.comparable).toBe(true)
    expect(revenue.compare).toMatchObject({ current: 750, previous: 10 * 31 + 5 * 31, through: '2026-11-30', previousThrough: '2026-10-31' })
  })

  it('sets a level against the last value of the month before', async () => {
    const recap = await loadRecap(scope, '2026-11', at('2026-12-01'))
    const mrr = metric(recap, 'mrr')

    expect(mrr.value).toBe(1500)
    expect(mrr.compare).toMatchObject({ current: 1500, previous: 1200 })
  })

  it('tells a metric nobody reported from zero', async () => {
    const recap = await loadRecap(scope, '2026-11', at('2026-12-01'))

    expect(metric(recap, 'socialViews')).toMatchObject({ value: null, comparable: false, compare: null, through: null })
    expect(metric(recap, 'newCustomers').value).toBeNull()
    expect(recap.funnel).toEqual({ socialViews: null, downloads: 4560, trials: 300, trialsConverted: 120, trialsRunning: null })
  })

  it('adds up revenue per app, leaving out removed apps', async () => {
    const recap = await loadRecap(scope, '2026-11', at('2026-12-01'))

    expect(recap.appRevenue).toEqual([
      { app: { id: lumen, name: 'Lumen Notes', kind: 'app', color: 'teal' }, revenue: 600 },
      { app: { id: pebble, name: 'Pebble Run', kind: 'app', color: 'pink' }, revenue: 150 },
    ])
  })

  it('lists the last twelve months and spots a record', async () => {
    const recap = await loadRecap(scope, '2026-11', at('2026-12-01'))

    expect(recap.months.map((entry) => entry.month)).toEqual([
      '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05',
      '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11',
    ])
    expect(recap.months[0]).toEqual({ month: '2025-12', revenue: 310 })
    expect(recap.months[2]).toEqual({ month: '2026-02', revenue: 280 })
    expect(recap.months.at(-1)).toEqual({ month: '2026-11', revenue: 750 })
    expect(recap.bestMonth).toBe(true)
  })

  it('has no comparison where history does not reach the month before', async () => {
    const recap = await loadRecap(scope, '2026-10', at('2026-12-01'))

    // Pebble Run's history starts on October 1, so October's revenue can't be compared.
    expect(metric(recap, 'revenue')).toMatchObject({ value: 465, comparable: false, compare: null })
    expect(recap.status).toEqual({ final: true, running: false, waitingFor: [], finalBy: null })
    expect(recap.covers).toEqual({ from: '2026-10-01', to: '2026-10-31' })
    // October is more than any month before it.
    expect(recap.bestMonth).toBe(true)
  })

  it('says the month is still running on its last day', async () => {
    const now = at('2026-11-30')
    const recap = await loadRecap(scope, recapMonthFor(now), now)

    expect(recap.month).toBe('2026-11')
    expect(recap.status.running).toBe(true)
    expect(recap.status.final).toBe(false)
  })

  it('leaves out a first month that history only partly covers', async () => {
    const recap = await loadRecap(small, '2026-11', at('2026-12-02'))

    expect(recap.months).toEqual([
      { month: '2026-09', revenue: 30 },
      { month: '2026-10', revenue: 31 },
      { month: '2026-11', revenue: 60 },
    ])
    expect(recap.bestMonth).toBe(true)
    // Two months on record are too few for a record.
    expect((await loadRecap(small, '2026-10', at('2026-12-02'))).bestMonth).toBe(false)
  })

  it('returns an empty recap for an organization without data', async () => {
    const recap = await loadRecap(empty, '2026-11', at('2026-12-02'))

    expect(recap.covers).toBeNull()
    expect(recap.status).toEqual({ final: false, running: false, waitingFor: [], finalBy: null })
    expect(recap.headlines.every((entry) => entry.value === null)).toBe(true)
    expect(recap.appRevenue).toEqual([])
    expect(recap.months).toEqual([])
    expect(recap.bestMonth).toBe(false)
  })

  it('reads only its own organization', async () => {
    const recap = await loadRecap(small, '2026-11', at('2026-12-02'))

    expect(recap.appRevenue.map((entry) => entry.app.name)).toEqual(['Tiny Timer'])
  })
})
