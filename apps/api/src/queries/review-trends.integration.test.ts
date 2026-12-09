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
import { getReviewTrends } from './review-insights.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('Review trends, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const first = randomUUID()
  const second = randomUUID()
  const today = todayUtc()
  const from = addDays(today, -6)
  const at = (day: string) => new Date(`${day}T12:00:00.000Z`)
  let scope: Scope

  const reading = (rating: number, day: string, overrides: Partial<ReviewReading> = {}): ReviewReading => ({
    appId: first,
    store: 'app_store',
    externalId: `review-${randomUUID().slice(0, 8)}`,
    rating,
    title: 'Title',
    body: 'Body',
    createdAt: at(day),
    ...overrides,
  })

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `trends-${randomUUID().slice(0, 8)}`)
    await db.insert(apps).values([
      { organizationId: scope.organizationId, id: first, name: 'First App' },
      { organizationId: scope.organizationId, id: second, name: 'Second App' },
    ])
    await saveReviews(scope, [
      reading(5, from, { territory: 'USA' }),
      reading(1, from, { territory: 'USA' }),
      reading(4, today, { territory: 'DEU' }),
      reading(2, today, { store: 'google_play', language: 'es-ES', territory: null }),
    ])
    // Rating counts: the first app read the day before the range and on its first and last
    // days, the second only on its last two. A fall counts as no new ratings.
    await upsertMetrics(scope, [
      { appId: first, date: addDays(from, -1), source: 'app_store', metric: 'rating_count', value: 100 },
      { appId: first, date: from, source: 'app_store', metric: 'rating_count', value: 110 },
      { appId: first, date: today, source: 'app_store', metric: 'rating_count', value: 130 },
      { appId: second, date: addDays(today, -1), source: 'app_store', metric: 'rating_count', value: 50 },
      { appId: second, date: today, source: 'app_store', metric: 'rating_count', value: 45 },
    ])
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  it('counts reviews per day by stars, and new ratings per day', async () => {
    const trends = await getReviewTrends.handler(scope, { from, to: today })
    const last = trends.days.length - 1
    expect(trends.days[0]).toBe(from)
    expect(trends.byStars[5][0]).toBe(1)
    expect(trends.byStars[1][0]).toBe(1)
    expect(trends.byStars[4][last]).toBe(1)
    expect(trends.byStars[2][last]).toBe(1)
    expect(trends.stores.app_store.ratingSum[0]).toBe(6)
    expect(trends.totals).toMatchObject({ count: 4, average: 3 })

    // The first day from the reading before the range; the last day the first app's 20 and the
    // second's fall, none; a day with no reading to compare with, not known.
    const newRatings = trends.storeRating.app_store.newRatings
    expect(newRatings[0]).toBe(10)
    expect(newRatings[last]).toBe(20)
    expect(newRatings[last - 1]).toBeNull()
    expect(newRatings[1]).toBeNull()
  })

  it('lists countries and languages apart', async () => {
    const { origins } = await getReviewTrends.handler(scope, { from, to: today })
    expect(origins.countries.map((origin) => [origin.code, origin.count, origin.average])).toEqual([
      ['US', 2, 3],
      ['DE', 1, 4],
    ])
    expect(origins.languages.map((origin) => [origin.code, origin.count])).toEqual([['es', 1]])
  })
})
