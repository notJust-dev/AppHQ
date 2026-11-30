import { randomUUID } from 'node:crypto'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createYouTubeConnector } from '../connectors/youtube/connector.js'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, assets, connections, metricDaily } from '../db/schema.js'
import { createSecrets } from '../lib/crypto.js'
import type { Scope } from '../organizations/scope.js'
import { getAppTimeline } from '../queries/get-app-timeline.js'
import { getOverview } from '../queries/get-overview.js'
import { getSocialPerformance } from '../queries/performance.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import { upsertMetrics } from './upsert.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

/**
 * Two YouTube channels on one app: each channel's numbers are stored on their own, the dashboard
 * shows their sum, and a day stored before as one summed row is replaced, never added to.
 */
describe.skipIf(!url)('numbers per connected account, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  let scope: Scope
  const secrets = createSecrets('d'.repeat(64))
  const log = { info() {}, warn() {}, error() {} }
  const run = randomUUID().slice(0, 8)
  const appId = randomUUID()
  const otherAppId = randomUUID()
  const env = { GOOGLE_OAUTH_CLIENT_ID: 'client.apps.googleusercontent.com', GOOGLE_OAUTH_CLIENT_SECRET: 'secret' }
  const ids = { a: '', b: '' }
  /** What each channel reports; channel B can be made to fail. */
  const google = {
    subscribers: { 'token-a': 1000, 'token-b': 500 } as Record<string, number>,
    views: { 'token-a': [100, 200], 'token-b': [10, 20] } as Record<string, number[]>,
    failB: false,
  }

  const fake = (async (target: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const address = new URL(String(target))
    const token = String((init?.headers as Record<string, string> | undefined)?.authorization ?? '').replace('Bearer ', '')
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (token === 'token-b' && google.failB) return json({ error: { message: 'backend error', errors: [{ reason: 'backendError' }] } }, 500)
    if (address.pathname === '/youtube/v3/channels') {
      return json({ items: [{ id: `UC${token}`, snippet: { title: token }, statistics: { subscriberCount: String(google.subscribers[token]) } }] })
    }
    if (address.hostname === 'youtubeanalytics.googleapis.com') {
      const [first = 0, second = 0] = google.views[token] ?? []
      return json({
        columnHeaders: [{ name: 'day' }, { name: 'views' }, { name: 'likes' }, { name: 'comments' }, { name: 'shares' }],
        rows: [
          ['2026-11-01', first, 0, 0, 0],
          ['2026-11-02', second, 0, 0, 0],
        ],
      })
    }
    return json({ error: { message: 'not found', errors: [{ reason: 'notFound' }] } }, 404)
  }) as typeof fetch

  const sync = async (day: string) => {
    const [app] = await db.select().from(apps).where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, appId)))
    const connector = createYouTubeConnector({ env, fetch: fake, now: () => new Date(`${day}T12:00:00Z`) })
    return connector.sync({ ...scope, app: app!, range: { from: '2026-11-01', to: '2026-11-02' }, log, secrets })
  }

  /** The app's stored rows of a metric: which channel, which day, what value. */
  const stored = (metric: string) =>
    db
      .select({ connectionId: metricDaily.connectionId, date: metricDaily.date, value: metricDaily.value })
      .from(metricDaily)
      .where(and(eq(metricDaily.appId, appId), eq(metricDaily.source, 'youtube'), eq(metricDaily.metric, metric)))
      .orderBy(asc(metricDaily.date), asc(metricDaily.value))

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `per-account-${randomUUID().slice(0, 8)}`)
    const { organizationId } = scope
    await db.insert(apps).values([
      { organizationId, id: appId, name: 'Two Channels' },
      { organizationId, id: otherAppId, name: 'Elsewhere' },
    ])
    for (const key of ['a', 'b'] as const) {
      const [made] = await db
        .insert(connections)
        .values({
          organizationId,
          provider: 'youtube',
          externalAccountId: `UC${key}-${run}`,
          displayName: `Channel ${key}`,
          accessTokenEnc: secrets.encrypt(`token-${key}`),
          expiresAt: new Date(Date.now() + 3_600_000),
        })
        .returning({ id: connections.id })
      ids[key] = made!.id
      await db.insert(assets).values({
        organizationId,
        kind: 'youtube_channel',
        externalId: `UC${key}-${run}`,
        name: `Channel ${key}`,
        appId,
        connectionId: made!.id,
      })
    }
    // Stored before numbers were kept per account: the two channels summed into one row.
    await upsertMetrics(scope, [
      { appId, date: '2026-10-01', source: 'youtube', metric: 'views', value: 500 },
      { appId, date: '2026-10-31', source: 'youtube', metric: 'followers', value: 1400 },
      { appId, date: '2026-11-01', source: 'youtube', metric: 'views', value: 999 },
      { appId: otherAppId, date: '2026-11-01', source: 'youtube', metric: 'views', value: 7 },
    ])
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  it('keeps one row without an account per key, and replaces it on a second write', async () => {
    await upsertMetrics(scope, [{ appId: otherAppId, date: '2026-11-01', source: 'youtube', metric: 'views', value: 8 }])
    expect(
      await db.select({ connectionId: metricDaily.connectionId, value: metricDaily.value }).from(metricDaily).where(and(eq(metricDaily.organizationId, scope.organizationId), eq(metricDaily.appId, otherAppId))),
    ).toEqual([{ connectionId: null, value: 8 }])
  })

  it('writes a row per channel and replaces the summed row of the same day', async () => {
    await sync('2026-11-03')

    expect(await stored('views')).toEqual([
      { connectionId: null, date: '2026-10-01', value: 500 },
      { connectionId: ids.b, date: '2026-11-01', value: 10 },
      { connectionId: ids.a, date: '2026-11-01', value: 100 },
      { connectionId: ids.b, date: '2026-11-02', value: 20 },
      { connectionId: ids.a, date: '2026-11-02', value: 200 },
    ])
    expect(await stored('followers')).toEqual([
      { connectionId: null, date: '2026-10-31', value: 1400 },
      { connectionId: ids.b, date: '2026-11-03', value: 500 },
      { connectionId: ids.a, date: '2026-11-03', value: 1000 },
    ])
    // Another app's row for the same day is not this app's to replace.
    expect(
      await db.select({ value: metricDaily.value }).from(metricDaily).where(and(eq(metricDaily.appId, otherAppId), isNull(metricDaily.connectionId))),
    ).toEqual([{ value: 8 }])
  })

  it('shows the sum of the channels everywhere the numbers are read', async () => {
    const timeline = await getAppTimeline.handler(scope, { appId, from: '2026-10-01', to: '2026-11-02' })
    const socialViews = timeline?.series.find((series) => series.key === 'socialViews')
    expect(socialViews?.summary).toBe(500 + 110 + 220)
    expect(socialViews?.values.slice(-2)).toEqual([110, 220])

    const overview = await getOverview.handler(scope, { from: '2026-11-01', to: '2026-11-02' })
    expect(overview.apps.find((entry) => entry.app.id === appId)?.totals.socialViews).toBe(330)

    const social = await getSocialPerformance.handler(scope, { appId, from: '2026-10-30', to: '2026-11-03' })
    const followers = social.series.find((series) => series.key === 'followers')
    expect(followers?.values).toEqual([null, 1400, null, null, 1500])
    expect(followers?.summary).toBe(1500)
  })

  it('keeps a failing channel’s days and writes no follower count for the day it failed', async () => {
    google.failB = true
    google.views['token-a'] = [150, 250]
    await expect(sync('2026-11-04')).rejects.toThrow(/1 of 2 YouTube channels failed/)

    // Channel A's days are rewritten; channel B's stay as they were, so the total doesn't drop.
    expect(await stored('views')).toEqual([
      { connectionId: null, date: '2026-10-01', value: 500 },
      { connectionId: ids.b, date: '2026-11-01', value: 10 },
      { connectionId: ids.a, date: '2026-11-01', value: 150 },
      { connectionId: ids.b, date: '2026-11-02', value: 20 },
      { connectionId: ids.a, date: '2026-11-02', value: 250 },
    ])
    expect((await stored('followers')).map((row) => row.date)).not.toContain('2026-11-04')
    const social = await getSocialPerformance.handler(scope, { appId, from: '2026-11-01', to: '2026-11-04' })
    expect(social.series.find((series) => series.key === 'followers')?.summary).toBe(1500)
  })

  it('removes a channel’s numbers with its connection', async () => {
    await db.delete(assets).where(and(eq(assets.organizationId, scope.organizationId), eq(assets.connectionId, ids.b)))
    await db.delete(connections).where(and(eq(connections.organizationId, scope.organizationId), eq(connections.id, ids.b)))
    expect((await stored('views')).map((row) => row.connectionId)).toEqual([null, ids.a, ids.a])
  })
})
