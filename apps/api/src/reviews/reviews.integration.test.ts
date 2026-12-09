import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, reviews } from '../db/schema.js'
import { getReviewSummary, listReviews, reviewConditions } from '../queries/reviews.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { markReviews, saveReviews, type ReviewReading } from './save.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('Reviews inbox, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const run = randomUUID().slice(0, 8)
  const appId = randomUUID()
  const now = new Date()
  let scope: Scope
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000)

  const reading = (id: string, overrides: Partial<ReviewReading> = {}): ReviewReading => ({
    appId,
    store: 'app_store',
    externalId: `${id}-${run}`,
    rating: 5,
    title: `Title ${id}`,
    body: `Body ${id}`,
    createdAt: daysAgo(1),
    ...overrides,
  })

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `reviews-${randomUUID().slice(0, 8)}`)
    await db.insert(apps).values({ organizationId: scope.organizationId, id: appId, name: 'Reviewed App' })
    await saveReviews(
      scope,
      [
        reading('new', { rating: 2, createdAt: daysAgo(1) }),
        reading('week', { rating: 4, createdAt: daysAgo(6), store: 'google_play' }),
        // A year of history arrives done.
        reading('old', { rating: 5, createdAt: daysAgo(200) }),
      ],
      now,
    )
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  const mine = () =>
    db
      .select()
      .from(reviews)
      .where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.appId, appId)))

  it('leaves recent reviews to do and old ones done', async () => {
    const saved = await mine()
    const done = Object.fromEntries(saved.map((review) => [review.externalId.split('-')[0], review.doneAt !== null]))
    expect(done).toEqual({ new: false, week: false, old: true })
  })

  it('makes an edited review to do again, but not a new reply', async () => {
    await markReviews(scope, eq(reviews.appId, appId), true)
    await saveReviews(scope, [reading('old', { rating: 5, createdAt: daysAgo(200), reply: 'Thank you!' })], now)
    expect((await mine()).every((review) => review.doneAt !== null)).toBe(true)

    await saveReviews(scope, [reading('old', { rating: 1, body: 'Changed my mind', createdAt: daysAgo(200) })], now)
    const old = (await mine()).find((review) => review.externalId === `old-${run}`)
    expect(old).toMatchObject({ rating: 1, body: 'Changed my mind', doneAt: null })
  })

  it('counts a review answered in the store as done, on arrival or later', async () => {
    await saveReviews(scope, [reading('answered', { createdAt: daysAgo(2), reply: 'Thanks!' }), reading('later', { createdAt: daysAgo(2) })], now)
    const state = async () =>
      Object.fromEntries(
        (await mine())
          .filter((review) => /^(answered|later)-/.test(review.externalId))
          .map((review) => [review.externalId.split('-')[0], review.doneAt !== null]),
      )
    expect(await state()).toEqual({ answered: true, later: false })

    await saveReviews(scope, [reading('later', { createdAt: daysAgo(2), reply: 'Thank you!' })], now)
    expect(await state()).toEqual({ answered: true, later: true })
    await db.delete(reviews).where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.body, 'Body answered')))
    await db.delete(reviews).where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.body, 'Body later')))
  })

  it('lists newest first, in pages, with filters', async () => {
    const first = await listReviews.handler(scope, { appId, limit: 2 })
    expect(first.reviews.map((review) => review.title)).toEqual(['Title new', 'Title week'])
    expect(first.reviews[0]).toMatchObject({ appName: 'Reviewed App', done: true })
    expect(first.next).not.toBeNull()

    const second = await listReviews.handler(scope, { appId, limit: 2, before: first.next ?? undefined })
    expect(second.reviews.map((review) => review.title)).toEqual(['Title old'])
    expect(second.next).toBeNull()

    const play = await listReviews.handler(scope, { appId, store: 'google_play', limit: 30 })
    expect(play.reviews.map((review) => review.title)).toEqual(['Title week'])
    const todo = await listReviews.handler(scope, { appId, status: 'todo', limit: 30 })
    expect(todo.reviews.map((review) => review.title)).toEqual(['Title old'])
    const done = await listReviews.handler(scope, { appId, status: 'done', limit: 30 })
    expect(done.reviews.map((review) => review.title)).toEqual(['Title new', 'Title week'])
  })

  it('finds reviews by their words, in the original or a translation', async () => {
    const titles = async (search: string) =>
      (await listReviews.handler(scope, { appId, search, limit: 30 })).reviews.map((review) => review.title)
    expect(await titles('body WEEK')).toEqual(['Title week'])
    expect(await titles('title')).toEqual(['Title new', 'Title week', 'Title old'])
    // LIKE's own wildcards are taken as they are.
    expect(await titles('%')).toEqual([])
    expect(await titles('Title_new')).toEqual([])

    await db
      .update(reviews)
      .set({ translations: { de: { title: 'Titel neu', body: 'Absturz beim Start', at: now.toISOString() } } })
      .where(eq(reviews.externalId, `new-${run}`))
    expect(await titles('absturz')).toEqual(['Title new'])
    // The same filter marks in bulk.
    expect(await markReviews(scope, reviewConditions(scope.organizationId, { appId, search: 'nothing like this' }), true)).toBe(0)
  })

  it('sums the ratings up', async () => {
    const summary = await getReviewSummary.handler(scope, { appId })
    expect(summary.total).toBe(3)
    // Ratings 2, 4 and 1 (the edited one).
    expect(summary.average).toBe(2.33)
    expect(summary.distribution.map(({ rating, count }) => ({ rating, count }))).toEqual([
      { rating: 5, count: 0 },
      { rating: 4, count: 1 },
      { rating: 3, count: 0 },
      { rating: 2, count: 1 },
      { rating: 1, count: 1 },
    ])
    expect(summary.todo).toBe(1)
    const [waiting] = (await listReviews.handler(scope, { appId, status: 'todo', limit: 30 })).reviews
    // The one to do counts under its own rating, and nowhere else.
    expect(summary.distribution.map((row) => row.todo)).toEqual([5, 4, 3, 2, 1].map((stars) => (stars === waiting!.rating ? 1 : 0)))
    expect(summary.todoLow).toBe(waiting!.rating <= 2 ? 1 : 0)
    expect(summary.oldestTodo).toBe(waiting!.createdAt)
    expect(summary.recent).toEqual({ count: 2, average: 3 })
  })

  it('marks by id or by filter, counting only the ones that change', async () => {
    expect(await markReviews(scope, reviewConditions(scope.organizationId, { appId }), true)).toBe(1)
    expect(await markReviews(scope, reviewConditions(scope.organizationId, { appId }), true)).toBe(0)
    const [newest] = (await mine()).filter((review) => review.externalId === `new-${run}`)
    expect(await markReviews(scope, undefined, false, [newest?.id ?? ''])).toBe(1)
    expect((await getReviewSummary.handler(scope, { appId })).todo).toBe(1)
  })
})
