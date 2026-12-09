import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps } from '../db/schema.js'
import { addDays, todayUtc } from '../lib/dates.js'
import { upsertMetrics } from '../metrics/upsert.js'
import { saveReviews, type ReviewReading } from '../reviews/save.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { getRatingsOverview } from './review-insights.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('Ratings overview, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const rated = randomUUID()
  const quiet = randomUUID()
  const now = new Date()
  const today = todayUtc(now)
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000)
  let scope: Scope

  const reading = (id: string, rating: number, createdAt: Date, overrides: Partial<ReviewReading> = {}): ReviewReading => ({
    appId: rated,
    store: 'app_store',
    externalId: `${id}-${randomUUID().slice(0, 8)}`,
    rating,
    title: `Title ${id}`,
    body: `Body ${id}`,
    createdAt,
    ...overrides,
  })

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `ratings-${randomUUID().slice(0, 8)}`)
    await db.insert(apps).values([
      { organizationId: scope.organizationId, id: rated, name: 'Rated App' },
      { organizationId: scope.organizationId, id: quiet, name: 'Quiet App' },
    ])
    // The App Store rating fell from 4.6 to 4.4 over 30 days, while 200 people rated; Google
    // Play's has one reading only, so nothing to compare.
    await upsertMetrics(scope, [
      { appId: rated, date: addDays(today, -31), source: 'app_store', metric: 'rating_average', value: 4.7 },
      { appId: rated, date: addDays(today, -30), source: 'app_store', metric: 'rating_average', value: 4.6 },
      { appId: rated, date: addDays(today, -30), source: 'app_store', metric: 'rating_count', value: 1000 },
      { appId: rated, date: today, source: 'app_store', metric: 'rating_average', value: 4.4 },
      { appId: rated, date: today, source: 'app_store', metric: 'rating_count', value: 1200 },
      { appId: rated, date: today, source: 'app_store', metric: 'rating_average', dimension: 'US', value: 1 },
      { appId: rated, date: today, source: 'google_play', metric: 'rating_average', value: 4.1 },
      { appId: quiet, date: today, source: 'app_store', metric: 'rating_average', value: 5 },
      { appId: quiet, date: today, source: 'app_store', metric: 'rating_count', value: 300 },
    ])
    await saveReviews(
      scope,
      [
        reading('low', 1, daysAgo(2)),
        reading('high', 5, daysAgo(3)),
        reading('older', 2, daysAgo(10)),
        reading('before', 4, daysAgo(40)),
        reading('ancient', 3, daysAgo(100)),
      ],
      now,
    )
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  it("gives each app's store ratings, how they moved, and what waits for an answer", async () => {
    const overview = await getRatingsOverview.handler(scope, {})
    const app = overview.apps.find((entry) => entry.appId === rated)!
    // The country rows are left out: the store-wide reading is the one with no country.
    expect(app.appStore).toMatchObject({ rating: 4.4, change: -0.2, count: 1200, newRatings: 200 })
    expect(app.googlePlay).toMatchObject({ rating: 4.1, change: null })
    expect(app.reviews).toEqual({ total: 5, count: 3, average: 2.67, previousCount: 1, previousAverage: 4 })
    expect(app.todo).toBe(3)
    expect(app.todoLow).toBe(2)
    expect(new Date(app.oldestTodo!).getTime()).toBe(daysAgo(10).getTime())

    const other = overview.apps.find((entry) => entry.appId === quiet)!
    expect(other.appStore).toMatchObject({ rating: 5, change: null, count: 300, newRatings: null })
    expect(other.reviews.count).toBe(0)

    // Together: the App Store weighted by each app's ratings, (4.4 × 1200 + 5 × 300) / 1500.
    // Its move leaves out the app with nothing to compare: -0.2, not (-0.2 × 1200) / 1500.
    expect(overview.totals.appStore).toEqual({ rating: 4.52, change: -0.2, count: 1500, newRatings: 200 })
    expect(overview.totals.googlePlay).toEqual({ rating: 4.1, change: null })
    expect(overview.totals).toMatchObject({ todo: 3, todoLow: 2, falling: 1 })
    expect(overview.totals.reviews).toEqual({ total: 5, count: 3, average: 2.67, previousCount: 1, previousAverage: 4 })
  })

  it('narrows to one app', async () => {
    const overview = await getRatingsOverview.handler(scope, { appId: quiet })
    expect(overview.apps.map((entry) => entry.appId)).toEqual([quiet])
    expect(overview.totals.todo).toBe(0)
  })
})
