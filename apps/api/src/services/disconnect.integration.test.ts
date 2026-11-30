import { randomUUID } from 'node:crypto'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import {
  account,
  apps,
  assets,
  connections,
  invitation,
  member,
  metricDaily,
  organization,
  postSnapshots,
  posts,
  reviews,
  session,
  syncRuns,
  user,
  verification,
} from '../db/schema.js'
import { createSecrets } from '../lib/crypto.js'
import { SCHEDULED } from '../sync/schedule.js'
import { TOKEN, buildTestApp } from '../test/auth.js'
import { testDatabaseUrl } from '../test/database.js'
import { oneGoogleGrant } from '../test/google.js'
import { defaultScope, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { ACCESS_HEADER, DASHBOARD_ACCESS } from '../trpc/init.js'
import { disconnectAccount } from './disconnect.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

const env = {
  GOOGLE_OAUTH_CLIENT_ID: 'test-google-client',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-secret',
  GOOGLE_REVOKE_URL: 'https://google.test/revoke',
  TIKTOK_CLIENT_KEY: 'test-tiktok-key',
  TIKTOK_CLIENT_SECRET: 'test-tiktok-secret',
  TIKTOK_API_URL: 'https://tiktok.test',
  META_APP_ID: 'test-meta-app',
  META_APP_SECRET: 'test-meta-secret',
  META_GRAPH_URL: 'https://graph.test',
} as NodeJS.ProcessEnv

interface Call {
  url: URL
  method: string
  body: URLSearchParams
}

/**
 * Stands in for Google, TikTok and Meta, recording every request. `fail` makes every provider
 * answer as if it were down.
 */
function providers(options: { fail?: boolean } = {}) {
  const calls: Call[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const target = new URL(String(input))
    calls.push({ url: target, method: init?.method ?? 'GET', body: new URLSearchParams(String(init?.body ?? '')) })
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (options.fail) return json({ error: 'server_error' }, 503)
    if (target.host === 'google.test') return new Response('', { status: 200 })
    if (target.pathname === '/v2/oauth/token/') {
      return json({ access_token: 'tt-fresh', expires_in: 7200, refresh_token: 'tt-refresh-2', open_id: 'x', scope: 'video.list' })
    }
    if (target.pathname === '/v2/oauth/revoke/') return json({})
    if (target.host === 'graph.test' && init?.method === 'DELETE') return json({ success: true })
    return json({ error: { message: 'unknown', code: 803 } }, 404)
  }) as typeof fetch
  const revocations = () => calls.filter((call) => call.method === 'DELETE' || /revoke/.test(call.url.pathname))
  return { calls, impl, revocations }
}

describe.skipIf(!url)('Disconnecting an account, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const secrets = createSecrets('d'.repeat(64))
  const tag = randomUUID().slice(0, 8)
  let a: Scope
  let b: Scope
  let app1: string
  let app2: string
  let appB: string

  const encrypt = (value: string) => secrets.encrypt(value)

  async function connection(scope: Scope, values: Partial<typeof connections.$inferInsert> & { provider: string }) {
    const [row] = await db
      .insert(connections)
      .values({ organizationId: scope.organizationId, externalAccountId: `${values.provider}-${randomUUID().slice(0, 8)}`, ...values })
      .returning()
    return row!
  }

  async function asset(scope: Scope, values: { kind: string; appId: string | null; connectionId: string }) {
    const [row] = await db
      .insert(assets)
      .values({ organizationId: scope.organizationId, externalId: `${values.kind}-${randomUUID().slice(0, 8)}`, name: 'Test asset', ...values })
      .returning()
    return row!
  }

  async function numbers(scope: Scope, values: { appId: string; source: string; connectionId?: string | null; date?: string; value?: number }) {
    await db.insert(metricDaily).values({
      organizationId: scope.organizationId,
      appId: values.appId,
      connectionId: values.connectionId ?? null,
      date: values.date ?? '2026-11-01',
      source: values.source,
      metric: 'views',
      value: values.value ?? 10,
    })
  }

  async function post(scope: Scope, values: { appId: string; platform: string; connectionId: string }) {
    const [row] = await db
      .insert(posts)
      .values({ organizationId: scope.organizationId, externalId: `post-${randomUUID()}`, publishedAt: new Date('2026-11-01T12:00:00Z'), ...values })
      .returning()
    await db.insert(postSnapshots).values({ organizationId: scope.organizationId, postId: row!.id, date: '2026-11-01', views: 5, likes: 1, comments: 0, shares: 0 })
    return row!
  }

  async function review(scope: Scope, values: { appId: string; store: string }) {
    await db.insert(reviews).values({
      organizationId: scope.organizationId,
      externalId: `review-${randomUUID()}`,
      rating: 5,
      body: 'Invented review text',
      createdAt: new Date('2026-11-01T12:00:00Z'),
      ...values,
    })
  }

  async function run(scope: Scope, values: { source: string; appId: string | null }) {
    await db.insert(syncRuns).values({ organizationId: scope.organizationId, status: 'error', error: 'Invented failure', ...values })
  }

  /**
   * Everything an organization holds, as counts per table, source and account. In a fixed order:
   * with other files scanning the same tables at once, Postgres may hand rows back in any order.
   */
  async function holdings(scope: Scope) {
    const [m, p, r, s, c, as, ps] = await Promise.all([
      db.select().from(metricDaily).where(eq(metricDaily.organizationId, scope.organizationId)).orderBy(asc(metricDaily.id)),
      db.select().from(posts).where(eq(posts.organizationId, scope.organizationId)).orderBy(asc(posts.id)),
      db.select().from(reviews).where(eq(reviews.organizationId, scope.organizationId)).orderBy(asc(reviews.id)),
      db
        .select()
        .from(syncRuns)
        .where(and(eq(syncRuns.organizationId, scope.organizationId), ne(syncRuns.source, SCHEDULED)))
        .orderBy(asc(syncRuns.id)),
      db.select().from(connections).where(eq(connections.organizationId, scope.organizationId)).orderBy(asc(connections.id)),
      db.select().from(assets).where(eq(assets.organizationId, scope.organizationId)).orderBy(asc(assets.id)),
      db
        .select()
        .from(postSnapshots)
        .where(eq(postSnapshots.organizationId, scope.organizationId))
        .orderBy(asc(postSnapshots.postId), asc(postSnapshots.date)),
    ])
    return { metrics: m, posts: p, reviews: r, runs: s, connections: c, assets: as, snapshots: ps }
  }

  const deps = (scope: Scope, fetch: typeof globalThis.fetch) => ({ ...scope, secrets, env, fetch })

  async function emptyOrganization(scope: Scope) {
    // Everything else hangs off apps and connections.
    await db.delete(apps).where(eq(apps.organizationId, scope.organizationId))
    await db.delete(assets).where(eq(assets.organizationId, scope.organizationId))
    await db.delete(syncRuns).where(eq(syncRuns.organizationId, scope.organizationId))
    await db.delete(connections).where(eq(connections.organizationId, scope.organizationId))
  }

  /**
   * Another test file syncs every organization that is due (sync/schedule.ts); a scheduled sync
   * that just finished keeps these out of it, so nothing writes to them while a test looks.
   */
  async function notDue(scope: Scope) {
    await db.insert(syncRuns).values({ organizationId: scope.organizationId, source: SCHEDULED, status: 'ok', finishedAt: new Date() })
  }

  /** Resets organization A to two apps; B keeps an app holding the same kinds of data. */
  async function fresh() {
    await emptyOrganization(a)
    await notDue(a)
    ;[app1, app2] = (
      await db
        .insert(apps)
        .values([
          { organizationId: a.organizationId, name: 'First app' },
          { organizationId: a.organizationId, name: 'Second app' },
        ])
        .returning({ id: apps.id })
    ).map((row) => row.id) as [string, string]
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
    a = await testOrganization(db, `disconnect-a-${tag}`)
    b = await testOrganization(db, `disconnect-b-${tag}`)
    await notDue(a)
    await notDue(b)
    appB = (await db.insert(apps).values({ organizationId: b.organizationId, name: 'Other organization app' }).returning({ id: apps.id }))[0]!.id
    // Organization B has an account of every kind, with data, that must never change.
    for (const [provider, kind] of [
      ['youtube', 'youtube_channel'],
      ['tiktok', 'tiktok_account'],
      ['facebook', 'facebook_page'],
      ['app_store', 'ios_app'],
    ] as const) {
      const theirs = await connection(b, { provider, refreshTokenEnc: encrypt('theirs'), details: { metaUserId: 'shared-person' } })
      await asset(b, { kind, appId: appB, connectionId: theirs.id })
      await numbers(b, { appId: appB, source: provider, connectionId: kind === 'ios_app' ? null : theirs.id })
      await numbers(b, { appId: appB, source: provider, date: '2026-10-01' })
      if (kind !== 'ios_app') await post(b, { appId: appB, platform: provider, connectionId: theirs.id })
      await run(b, { source: provider, appId: appB })
    }
    await review(b, { appId: appB, store: 'app_store' })
  })

  afterAll(async () => {
    for (const scope of [a, b].filter(Boolean)) {
      await emptyOrganization(scope)
      await db.delete(organization).where(eq(organization.id, scope.organizationId))
    }
    await sql.end({ timeout: 5 })
  })

  it('a YouTube channel takes its videos, numbers and the old combined rows; the other channel keeps all of its own', async () => {
    await fresh()
    const bBefore = await holdings(b)
    const gone = await connection(a, { provider: 'youtube', displayName: '@first', refreshTokenEnc: encrypt('yt-refresh-1'), accessTokenEnc: encrypt('yt-access-1') })
    const kept = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-refresh-2') })
    await asset(a, { kind: 'youtube_channel', appId: app1, connectionId: gone.id })
    await asset(a, { kind: 'youtube_channel', appId: app1, connectionId: kept.id })
    await numbers(a, { appId: app1, source: 'youtube', connectionId: gone.id })
    // Its rows on an app it was taken off, and the sums there from before numbers were per account.
    await numbers(a, { appId: app2, source: 'youtube', connectionId: gone.id })
    await numbers(a, { appId: app2, source: 'youtube', date: '2026-09-01' })
    await numbers(a, { appId: app1, source: 'youtube', connectionId: kept.id })
    await numbers(a, { appId: app1, source: 'youtube', date: '2026-10-01' })
    await numbers(a, { appId: app1, source: 'tiktok', date: '2026-10-01' })
    await post(a, { appId: app1, platform: 'youtube', connectionId: gone.id })
    const keptPost = await post(a, { appId: app1, platform: 'youtube', connectionId: kept.id })
    await run(a, { source: 'youtube', appId: app1 })
    await run(a, { source: 'tiktok', appId: app1 })

    const google = providers()
    const result = await disconnectAccount(deps(a, google.impl), gone.id)
    expect(result).toEqual({ provider: 'youtube', displayName: '@first', revocation: 'revoked' })
    expect(google.revocations()).toHaveLength(1)
    expect(google.calls[0]?.url.toString()).toBe('https://google.test/revoke')
    expect(google.calls[0]?.method).toBe('POST')
    expect(google.calls[0]?.body.get('token')).toBe('yt-refresh-1')

    const after = await holdings(a)
    expect(after.connections.map((row) => row.id)).toEqual([kept.id])
    expect(after.assets.map((row) => row.connectionId)).toEqual([kept.id])
    expect(after.posts.map((row) => row.id)).toEqual([keptPost.id])
    expect(after.snapshots.map((row) => row.postId)).toEqual([keptPost.id])
    expect(after.metrics.map((row) => [row.appId, row.source, row.connectionId]).sort()).toEqual(
      [
        [app1, 'tiktok', null],
        [app1, 'youtube', kept.id],
      ].sort(),
    )
    expect(after.runs.map((row) => row.source)).toEqual(['tiktok'])
    // The apps stay.
    expect((await db.select().from(apps).where(inArray(apps.id, [app1, app2]))).length).toBe(2)
    expect(await holdings(b)).toEqual(bBefore)
  })

  it('a revocation that fails still deletes, and says so', async () => {
    await fresh()
    const channel = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-refresh-3') })
    await asset(a, { kind: 'youtube_channel', appId: app1, connectionId: channel.id })
    await numbers(a, { appId: app1, source: 'youtube', connectionId: channel.id })

    const down = providers({ fail: true })
    expect((await disconnectAccount(deps(a, down.impl), channel.id)).revocation).toBe('unconfirmed')
    expect(down.revocations()).toHaveLength(1)
    const after = await holdings(a)
    expect(after.connections).toEqual([])
    expect(after.metrics).toEqual([])
  })

  it('two channels of one Google grant: the second finds the grant ended, which counts as revoked; other refusals do not', async () => {
    await fresh()
    const first = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-grant-1') })
    const second = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-grant-2') })
    const third = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-other') })
    const grant = oneGoogleGrant(['yt-grant-1', 'yt-grant-2'])

    expect((await disconnectAccount(deps(a, grant.impl), first.id)).revocation).toBe('revoked')
    expect((await disconnectAccount(deps(a, grant.impl), second.id)).revocation).toBe('revoked')
    expect(grant.answers).toEqual([200, 400])
    // Google refuses for another reason: not confirmed.
    expect((await disconnectAccount(deps(a, grant.impl), third.id)).revocation).toBe('unconfirmed')
    expect(grant.answers).toEqual([200, 400, 400])
    expect((await holdings(a)).connections).toEqual([])
  })

  it('an account that already lost access is deleted without asking the provider', async () => {
    await fresh()
    const lost = await connection(a, { provider: 'tiktok', status: 'needs_reauth', refreshTokenEnc: encrypt('tt-dead') })
    await asset(a, { kind: 'tiktok_account', appId: app1, connectionId: lost.id })
    await post(a, { appId: app1, platform: 'tiktok', connectionId: lost.id })

    const tiktok = providers()
    expect((await disconnectAccount(deps(a, tiktok.impl), lost.id)).revocation).toBe('unconfirmed')
    expect(tiktok.calls).toEqual([])
    const after = await holdings(a)
    expect(after.connections).toEqual([])
    expect(after.posts).toEqual([])
  })

  it('TikTok refreshes an expired access token, then revokes with the new one', async () => {
    await fresh()
    const expired = await connection(a, {
      provider: 'tiktok',
      accessTokenEnc: encrypt('tt-old'),
      refreshTokenEnc: encrypt('tt-refresh-1'),
      expiresAt: new Date(Date.now() - 60_000),
    })
    const other = await connection(a, { provider: 'tiktok', accessTokenEnc: encrypt('tt-other') })
    await asset(a, { kind: 'tiktok_account', appId: app1, connectionId: expired.id })
    await asset(a, { kind: 'tiktok_account', appId: app1, connectionId: other.id })
    await numbers(a, { appId: app1, source: 'tiktok', connectionId: expired.id })
    await numbers(a, { appId: app1, source: 'tiktok', connectionId: other.id })
    await numbers(a, { appId: app1, source: 'tiktok', date: '2026-10-01' })

    const tiktok = providers()
    expect((await disconnectAccount(deps(a, tiktok.impl), expired.id)).revocation).toBe('revoked')
    expect(tiktok.calls.map((call) => call.url.pathname)).toEqual(['/v2/oauth/token/', '/v2/oauth/revoke/'])
    expect(tiktok.calls[0]?.body.get('refresh_token')).toBe('tt-refresh-1')
    expect(tiktok.calls[1]?.body.get('token')).toBe('tt-fresh')
    const after = await holdings(a)
    expect(after.metrics.map((row) => row.connectionId)).toEqual([other.id])
  })

  it.each([
    ['app_store', 'ios_app'],
    ['google_play', 'android_app'],
    ['revenuecat', 'revenuecat_project'],
    ['search_console', 'search_console_site'],
  ] as const)('the last %s key takes every row of its source, on any app, and nothing to revoke', async (provider, kind) => {
    await fresh()
    const bBefore = await holdings(b)
    const key = await connection(a, { provider, accessTokenEnc: encrypt('{"key":"invented"}') })
    await asset(a, { kind, appId: app1, connectionId: key.id })
    // An asset of it waiting for an app holds nothing yet.
    await asset(a, { kind, appId: null, connectionId: key.id })
    await numbers(a, { appId: app1, source: provider })
    // The same source left on an app the key no longer feeds, and another source on its app.
    await numbers(a, { appId: app2, source: provider })
    await numbers(a, { appId: app1, source: 'youtube' })
    for (const store of ['app_store', 'google_play']) {
      await review(a, { appId: app1, store })
      await review(a, { appId: app2, store })
    }
    await run(a, { source: provider, appId: null })
    await run(a, { source: provider, appId: app1 })
    await run(a, { source: provider, appId: app2 })
    await run(a, { source: 'youtube', appId: app1 })

    const nobody = providers()
    expect((await disconnectAccount(deps(a, nobody.impl), key.id)).revocation).toBe('none')
    expect(nobody.calls).toEqual([])

    const after = await holdings(a)
    expect(after.connections).toEqual([])
    expect(after.assets).toEqual([])
    expect(after.metrics.map((row) => [row.appId, row.source])).toEqual([[app1, 'youtube']])
    const storeOfKey = provider === 'app_store' || provider === 'google_play' ? provider : null
    expect(after.reviews.map((row) => [row.appId, row.store]).sort()).toEqual(
      [
        [app1, 'app_store'],
        [app1, 'google_play'],
        [app2, 'app_store'],
        [app2, 'google_play'],
      ].filter(([, store]) => store !== storeOfKey).sort(),
    )
    expect(after.runs.map((row) => row.source)).toEqual(['youtube'])
    expect(await holdings(b)).toEqual(bBefore)
  })

  it('an App Store app taken off its app before the disconnect leaves nothing behind there', async () => {
    await fresh()
    const key = await connection(a, { provider: 'app_store', accessTokenEnc: encrypt('{"key":"invented"}') })
    // Moved off app 1 earlier: its downloads and reviews stayed there, without a link to the key.
    await asset(a, { kind: 'ios_app', appId: null, connectionId: key.id })
    await numbers(a, { appId: app1, source: 'app_store' })
    await review(a, { appId: app1, store: 'app_store' })
    await run(a, { source: 'app_store', appId: app1 })

    await disconnectAccount(deps(a, providers().impl), key.id)
    const after = await holdings(a)
    expect(after.metrics).toEqual([])
    expect(after.reviews).toEqual([])
    expect(after.runs).toEqual([])
  })

  /** Two demo apps in organization A, as the demo seed marks them. */
  async function demoApps() {
    return (
      await db
        .insert(apps)
        .values([
          { organizationId: a.organizationId, name: 'Demo app', demo: true },
          { organizationId: a.organizationId, name: 'Other demo app', demo: true },
        ])
        .returning({ id: apps.id })
    ).map((row) => row.id) as [string, string]
  }

  it('the only YouTube channel, on a demo app, leaves nothing of its own there; generated rows stay', async () => {
    await fresh()
    const [demo1, demo2] = await demoApps()
    const channel = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-demo') })
    await asset(a, { kind: 'youtube_channel', appId: demo1, connectionId: channel.id })
    await numbers(a, { appId: demo1, source: 'youtube', connectionId: channel.id })
    // A combined row from before numbers were per account, on the app it fed.
    await numbers(a, { appId: demo1, source: 'youtube', date: '2026-10-01' })
    await post(a, { appId: demo1, platform: 'youtube', connectionId: channel.id })
    await run(a, { source: 'youtube', appId: demo1 })
    await run(a, { source: 'youtube', appId: null })
    // Generated demo data that no account fed.
    await numbers(a, { appId: demo1, source: 'tiktok' })
    await numbers(a, { appId: demo2, source: 'youtube' })
    const generated = await post(a, { appId: demo2, platform: 'youtube', connectionId: channel.id })
    await db.update(posts).set({ connectionId: null }).where(eq(posts.id, generated.id))
    await run(a, { source: 'youtube', appId: demo2 })

    await disconnectAccount(deps(a, providers().impl), channel.id)
    const after = await holdings(a)
    expect(after.connections).toEqual([])
    expect(after.assets).toEqual([])
    expect(after.posts.map((row) => row.id)).toEqual([generated.id])
    expect(after.snapshots.map((row) => row.postId)).toEqual([generated.id])
    expect(after.metrics.map((row) => [row.appId, row.source, row.connectionId]).sort()).toEqual(
      [
        [demo1, 'tiktok', null],
        [demo2, 'youtube', null],
      ].sort(),
    )
    expect(after.runs.map((row) => [row.appId, row.source])).toEqual([[demo2, 'youtube']])
  })

  it('the only App Store key, on a demo app, takes its numbers and reviews there; generated rows stay', async () => {
    await fresh()
    const [demo1, demo2] = await demoApps()
    const key = await connection(a, { provider: 'app_store', accessTokenEnc: encrypt('{"key":"invented"}') })
    await asset(a, { kind: 'ios_app', appId: demo1, connectionId: key.id })
    await numbers(a, { appId: demo1, source: 'app_store' })
    await review(a, { appId: demo1, store: 'app_store' })
    await run(a, { source: 'app_store', appId: demo1 })
    await run(a, { source: 'app_store', appId: null })
    // Generated demo data that no key fed.
    await numbers(a, { appId: demo1, source: 'youtube' })
    await review(a, { appId: demo1, store: 'google_play' })
    await numbers(a, { appId: demo2, source: 'app_store' })
    await review(a, { appId: demo2, store: 'app_store' })
    await run(a, { source: 'app_store', appId: demo2 })

    await disconnectAccount(deps(a, providers().impl), key.id)
    const after = await holdings(a)
    expect(after.connections).toEqual([])
    expect(after.assets).toEqual([])
    expect(after.metrics.map((row) => [row.appId, row.source]).sort()).toEqual(
      [
        [demo1, 'youtube'],
        [demo2, 'app_store'],
      ].sort(),
    )
    expect(after.reviews.map((row) => [row.appId, row.store]).sort()).toEqual(
      [
        [demo1, 'google_play'],
        [demo2, 'app_store'],
      ].sort(),
    )
    expect(after.runs.map((row) => [row.appId, row.source])).toEqual([[demo2, 'app_store']])
  })

  it('with two RevenueCat keys, disconnecting one leaves the other’s rows', async () => {
    await fresh()
    const gone = await connection(a, { provider: 'revenuecat' })
    const kept = await connection(a, { provider: 'revenuecat' })
    await asset(a, { kind: 'revenuecat_project', appId: app1, connectionId: gone.id })
    await asset(a, { kind: 'revenuecat_project', appId: app2, connectionId: kept.id })
    await numbers(a, { appId: app1, source: 'revenuecat' })
    await numbers(a, { appId: app2, source: 'revenuecat' })
    await run(a, { source: 'revenuecat', appId: app1 })
    await run(a, { source: 'revenuecat', appId: app2 })

    await disconnectAccount(deps(a, providers().impl), gone.id)
    const after = await holdings(a)
    expect(after.connections.map((row) => row.id)).toEqual([kept.id])
    expect(after.metrics.map((row) => [row.appId, row.source])).toEqual([[app2, 'revenuecat']])
    expect(after.runs.map((row) => row.appId)).toEqual([app2])
  })

  it('with two YouTube channels, the first leaves the other’s rows and the second clears every youtube row', async () => {
    await fresh()
    const first = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-a') })
    const second = await connection(a, { provider: 'youtube', refreshTokenEnc: encrypt('yt-b') })
    await asset(a, { kind: 'youtube_channel', appId: app1, connectionId: first.id })
    await asset(a, { kind: 'youtube_channel', appId: app1, connectionId: second.id })
    await numbers(a, { appId: app1, source: 'youtube', connectionId: first.id })
    await numbers(a, { appId: app1, source: 'youtube', connectionId: second.id })
    // Left on another app, and a post whose account was lost long ago.
    await numbers(a, { appId: app2, source: 'youtube', date: '2026-09-01' })
    const orphan = await post(a, { appId: app2, platform: 'youtube', connectionId: second.id })
    await db.update(posts).set({ connectionId: null }).where(eq(posts.id, orphan.id))
    const secondPost = await post(a, { appId: app1, platform: 'youtube', connectionId: second.id })
    await numbers(a, { appId: app2, source: 'tiktok' })

    await disconnectAccount(deps(a, providers().impl), first.id)
    let after = await holdings(a)
    expect(after.metrics.map((row) => [row.appId, row.connectionId]).sort()).toEqual(
      [
        [app1, second.id],
        [app2, null],
        [app2, null],
      ].sort(),
    )
    expect(after.posts.map((row) => row.id).sort()).toEqual([orphan.id, secondPost.id].sort())

    await disconnectAccount(deps(a, providers().impl), second.id)
    after = await holdings(a)
    expect(after.metrics.map((row) => row.source)).toEqual(['tiktok'])
    expect(after.posts).toEqual([])
    expect(after.snapshots).toEqual([])
  })

  it('Facebook revokes only with the last Page or account of a sign-in', async () => {
    await fresh()
    const signIn = { metaUserId: 'person-1', systemUser: false }
    const page = await connection(a, { provider: 'facebook', accessTokenEnc: encrypt('page-token'), details: signIn })
    const instagram = await connection(a, {
      provider: 'instagram',
      accessTokenEnc: encrypt('page-token'),
      refreshTokenEnc: encrypt('user-token'),
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      details: signIn,
    })
    // Another person's Page, from another sign-in.
    const otherPage = await connection(a, { provider: 'facebook', accessTokenEnc: encrypt('other-page-token'), details: { metaUserId: 'person-2', systemUser: false } })
    for (const [row, kind] of [[page, 'facebook_page'], [instagram, 'instagram_account'], [otherPage, 'facebook_page']] as const) {
      await asset(a, { kind, appId: app1, connectionId: row.id })
      await numbers(a, { appId: app1, source: row.provider, connectionId: row.id })
      await post(a, { appId: app1, platform: row.provider, connectionId: row.id })
    }

    const meta = providers()
    expect((await disconnectAccount(deps(a, meta.impl), page.id)).revocation).toBe('kept')
    expect(meta.revocations()).toEqual([])
    let after = await holdings(a)
    expect(after.connections.map((row) => row.id).sort()).toEqual([instagram.id, otherPage.id].sort())
    expect(after.posts.map((row) => row.connectionId).sort()).toEqual([instagram.id, otherPage.id].sort())
    expect(after.metrics.map((row) => row.connectionId).sort()).toEqual([instagram.id, otherPage.id].sort())

    // The last account of the sign-in: revoked with the person's own token.
    expect((await disconnectAccount(deps(a, meta.impl), instagram.id)).revocation).toBe('revoked')
    expect(meta.revocations()).toHaveLength(1)
    const [revocation] = meta.revocations()
    expect(revocation?.url.pathname).toBe('/v27.0/me/permissions')
    expect(revocation?.url.searchParams.get('access_token')).toBe('user-token')

    // A Page keeps no user token: the app's own token revokes the person by id.
    expect((await disconnectAccount(deps(a, meta.impl), otherPage.id)).revocation).toBe('revoked')
    const last = meta.revocations().at(-1)
    expect(last?.url.pathname).toBe('/v27.0/person-2/permissions')
    expect(last?.url.searchParams.get('access_token')).toBe('test-meta-app|test-meta-secret')
    after = await holdings(a)
    expect(after.connections).toEqual([])
    expect(after.posts).toEqual([])
  })

  it('older Instagram rows of one sign-in are told apart by their sign-in token; a system user is not revoked', async () => {
    await fresh()
    const first = await connection(a, { provider: 'instagram', refreshTokenEnc: encrypt('old-user-token'), expiresAt: new Date(Date.now() + 86_400_000) })
    const second = await connection(a, { provider: 'instagram', refreshTokenEnc: encrypt('old-user-token'), expiresAt: new Date(Date.now() + 86_400_000) })
    const meta = providers()
    expect((await disconnectAccount(deps(a, meta.impl), first.id)).revocation).toBe('kept')
    expect(meta.revocations()).toEqual([])
    expect((await disconnectAccount(deps(a, meta.impl), second.id)).revocation).toBe('revoked')
    expect(meta.revocations()[0]?.url.searchParams.get('access_token')).toBe('old-user-token')

    // Unified login: a business's system-user token, which no call revokes.
    const system = await connection(a, { provider: 'instagram', refreshTokenEnc: encrypt('suat'), details: { metaUserId: 'system-1', systemUser: true } })
    const quiet = providers()
    expect((await disconnectAccount(deps(a, quiet.impl), system.id)).revocation).toBe('unconfirmed')
    expect(quiet.revocations()).toEqual([])
    expect((await holdings(a)).connections).toEqual([])
  })

  it('refuses a connection of another organization', async () => {
    await fresh()
    const [theirs] = await db.select().from(connections).where(and(eq(connections.organizationId, b.organizationId), eq(connections.provider, 'youtube')))
    const bBefore = await holdings(b)
    const nobody = providers()
    await expect(disconnectAccount(deps(a, nobody.impl), theirs!.id)).rejects.toThrow('no longer connected')
    expect(nobody.calls).toEqual([])
    expect(await holdings(b)).toEqual(bBefore)
  })

  describe('through the API', () => {
    let built: Awaited<ReturnType<typeof buildTestApp>>
    let password: Scope
    const email = (name: string) => `${name}-${tag}@example.com`
    const people = ['owner', 'admin', 'member'].map(email)
    const cookies: Record<string, string> = {}
    const madeInDefault: string[] = []

    const call = (path: string, headers: Record<string, string>, input?: unknown) =>
      input === undefined
        ? built.app.inject({ method: 'GET', url: `/trpc/${path}`, headers: { authorization: `Bearer ${TOKEN}`, ...headers } })
        : built.app.inject({
            method: 'POST',
            url: `/trpc/${path}`,
            headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers },
            payload: JSON.stringify(input),
          })
    const data = <T>(res: { json(): unknown }) => (res.json() as { result: { data: T } }).result.data
    const key = async (scope: Scope) => {
      const row = await connection(scope, { provider: 'revenuecat' })
      if (scope === password) madeInDefault.push(row.id)
      return row.id
    }

    beforeAll(async () => {
      built = await buildTestApp({
        db,
        allowDashboardPassword: true,
        database: drizzleAdapter(db, { provider: 'pg', schema: { user, session, account, verification, organization, member, invitation } }),
      })
      password = await defaultScope(db)
      for (const role of ['owner', 'admin', 'member'] as const) {
        const signedIn = await built.signIn({ email: email(role), emailVerified: true })
        await db.insert(member).values({ organizationId: a.organizationId, userId: signedIn.userId!, role })
        cookies[role] = signedIn.cookie
      }
    })

    afterAll(async () => {
      await built?.app.close()
      await db.delete(user).where(inArray(user.email, people))
      if (madeInDefault.length > 0) await db.delete(connections).where(inArray(connections.id, madeInDefault))
    })

    it('refuses a member who is not an owner or an admin, and deletes nothing', async () => {
      const id = await key(a)
      expect(data(await call('accounts.permissions', { cookie: cookies.member! }))).toEqual({ canDisconnect: false })
      const res = await call('accounts.disconnect', { cookie: cookies.member! }, { connectionId: id })
      expect(res.statusCode).toBe(403)
      expect((res.json() as { error: { message: string } }).error.message).toBe('Only an owner or an admin can disconnect accounts.')
      expect(await db.select().from(connections).where(eq(connections.id, id))).toHaveLength(1)
    })

    it.each(['owner', 'admin'])('lets an %s disconnect', async (role) => {
      const id = await key(a)
      expect(data(await call('accounts.permissions', { cookie: cookies[role]! }))).toEqual({ canDisconnect: true })
      const res = await call('accounts.disconnect', { cookie: cookies[role]! }, { connectionId: id })
      expect(res.statusCode).toBe(200)
      expect(data(res)).toMatchObject({ provider: 'revenuecat', revocation: 'none' })
      expect(await db.select().from(connections).where(eq(connections.id, id))).toHaveLength(0)
    })

    it('lets the dashboard password disconnect, as an owner', async () => {
      const id = await key(password)
      const headers = { [ACCESS_HEADER]: DASHBOARD_ACCESS }
      expect(data(await call('accounts.permissions', headers))).toEqual({ canDisconnect: true })
      expect((await call('accounts.disconnect', headers, { connectionId: id })).statusCode).toBe(200)
      expect(await db.select().from(connections).where(eq(connections.id, id))).toHaveLength(0)
    })
  })
})
