import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assignAsset } from '../assets/store.js'
import { createTikTokConnector } from '../connectors/tiktok/connector.js'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, assets, connections, metricDaily, postSnapshots, posts } from '../db/schema.js'
import { createSecrets } from '../lib/crypto.js'
import { listPosts } from '../queries/list-posts.js'
import { assetOf } from '../test/assets.js'
import { testDatabaseUrl } from '../test/database.js'
import { defaultScope, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { ConnectInputError } from './connect-app-store.js'
import { connectTikTok } from './connect-tiktok.js'
import { tiktokDailyFrom } from '../queries/tiktok-history.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

const env = {
  TIKTOK_CLIENT_KEY: 'ck_test',
  TIKTOK_CLIENT_SECRET: 'cs_test',
  TIKTOK_API_URL: 'https://tiktok.test',
} as NodeJS.ProcessEnv

interface FakeVideo {
  id: string
  create_time: number
  view_count?: number | null
  like_count?: number
}

/**
 * Stands in for TikTok: rotating refresh tokens (an old one stops working), two-hour access
 * tokens, and videos whose totals the test moves forward between "days". An endpoint can be told
 * to answer for a video with other counts than its real ones.
 */
function fakeTikTok(openId: string) {
  const state = {
    scope: 'user.info.basic,user.info.profile,user.info.stats,video.list',
    refreshToken: 'rft.0',
    accessToken: 'act.0',
    issued: 0,
    revoked: [] as string[],
    rejectRefresh: false,
    followers: 1200,
    videos: [
      { id: `${openId}-v1`, create_time: Date.parse('2026-10-01T12:00:00Z') / 1000, view_count: 50_000 },
      { id: `${openId}-v2`, create_time: Date.parse('2026-11-01T12:00:00Z') / 1000, view_count: 8_000 },
    ] as FakeVideo[],
    /** What the list and the query say about a video in place of its real counts, by video id. */
    listSays: new Map<string, Partial<FakeVideo>>(),
    querySays: new Map<string, Partial<FakeVideo>>(),
    /** The ids each call to the query asked for. */
    queried: [] as string[][],
  }

  const issue = () => {
    state.issued++
    state.accessToken = `act.${state.issued}`
    state.refreshToken = `rft.${state.issued}`
    return {
      access_token: state.accessToken,
      expires_in: 7200,
      refresh_token: state.refreshToken,
      refresh_expires_in: 15_552_000,
      open_id: openId,
      scope: state.scope,
      token_type: 'Bearer',
    }
  }

  const impl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input))
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    const ok = { code: 'ok', message: '', log_id: 'log' }

    if (pathname === '/v2/oauth/token/') {
      const form = new URLSearchParams(String(init?.body))
      if (form.get('client_secret') !== 'cs_test') return json({ error: 'invalid_client' }, 401)
      if (form.get('grant_type') === 'authorization_code') {
        if (form.get('code') !== 'good-code') return json({ error: 'invalid_grant' }, 400)
        return json(issue())
      }
      if (state.rejectRefresh || form.get('refresh_token') !== state.refreshToken) {
        return json({ error: 'invalid_grant', error_description: 'Refresh token is invalid.' }, 400)
      }
      return json(issue())
    }
    if (pathname === '/v2/oauth/revoke/') {
      state.revoked.push(new URLSearchParams(String(init?.body)).get('token') ?? '')
      return json({})
    }

    const auth = new Headers(init?.headers).get('authorization')
    if (auth !== `Bearer ${state.accessToken}`) {
      return json({ data: {}, error: { code: 'access_token_invalid', message: 'expired' } }, 401)
    }
    if (pathname === '/v2/user/info/') {
      const fields = searchParams.get('fields') ?? ''
      return json({
        data: {
          user: {
            open_id: openId,
            display_name: 'Tiny Kicks',
            ...(fields.includes('username') ? { username: 'tinykicks' } : {}),
            ...(fields.includes('follower_count') ? { follower_count: state.followers } : {}),
          },
        },
        error: ok,
      })
    }
    if (pathname === '/v2/video/list/') {
      return json({
        data: {
          videos: state.videos.map((v) => ({
            ...v,
            ...state.listSays.get(v.id),
            title: '',
            video_description: `Video ${v.id}`,
          })),
          cursor: 0,
          has_more: false,
        },
        error: ok,
      })
    }
    if (pathname === '/v2/video/query/') {
      const { filters } = JSON.parse(String(init?.body)) as { filters: { video_ids: string[] } }
      state.queried.push(filters.video_ids)
      return json({
        data: {
          videos: state.videos
            .filter((v) => filters.video_ids.includes(v.id))
            .map((v) => ({ ...v, ...state.querySays.get(v.id), video_description: `Video ${v.id}` })),
        },
        error: ok,
      })
    }
    return json({ data: {}, error: { code: 'not_found', message: pathname } }, 404)
  }) as typeof fetch

  return { state, impl }
}

describe.skipIf(!url)('TikTok, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  let scope: Scope
  const secrets = createSecrets('d'.repeat(64))
  /** The views the two videos had when the account was connected, on the days they went up. */
  const history = [
    { date: '2026-10-01', value: 50_000 },
    { date: '2026-11-01', value: 8_000 },
  ]
  const nonZero = (rows: { date: string; value: number }[]) => rows.filter((row) => row.value !== 0)
  const log = { info() {}, warn() {}, error() {} }
  const appId = randomUUID()
  /** Where the account is moved to at the end. */
  const movedTo = randomUUID()
  const openId = `open-${randomUUID().slice(0, 8)}`
  const tiktok = fakeTikTok(openId)
  const at = (iso: string) => () => new Date(iso)
  const redirectUri = 'https://dash.example/connect/tiktok/callback'

  const app = async () => {
    const [row] = await db.select().from(apps).where(eq(apps.id, appId))
    if (!row) throw new Error('app missing')
    return row
  }
  const connection = async () => {
    const [row] = await db
      .select()
      .from(connections)
      .where(and(eq(connections.provider, 'tiktok'), eq(connections.externalAccountId, openId)))
    if (!row) throw new Error('connection missing')
    return row
  }
  const metric = (name: string) =>
    db
      .select({ date: metricDaily.date, value: metricDaily.value })
      .from(metricDaily)
      .where(and(eq(metricDaily.appId, appId), eq(metricDaily.source, 'tiktok'), eq(metricDaily.metric, name)))
      .orderBy(metricDaily.date)

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await defaultScope(db)
    await db.insert(apps).values({ organizationId: scope.organizationId, id: appId, name: 'TikTok Test App' })
  })

  afterAll(async () => {
    await db.delete(assets).where(eq(assets.externalId, openId))
    await db.delete(apps).where(and(eq(apps.organizationId, scope.organizationId), inArray(apps.id, [appId, movedTo])))
    await db.delete(connections).where(eq(connections.externalAccountId, openId))
    await sql.end({ timeout: 5 })
  })

  it('refuses an account that did not grant access to its videos, and revokes the token', async () => {
    tiktok.state.scope = 'user.info.basic'
    await expect(
      connectTikTok({ ...scope, secrets, env, fetch: tiktok.impl }, { code: 'good-code', redirectUri, appId }),
    ).rejects.toBeInstanceOf(ConnectInputError)
    expect(tiktok.state.revoked).toEqual(['act.1'])
    tiktok.state.scope = 'user.info.basic,user.info.profile,user.info.stats,video.list'
  })

  it('stores the account against the app, with its tokens encrypted', async () => {
    const result = await connectTikTok(
      { ...scope, secrets, env, fetch: tiktok.impl },
      { code: 'good-code', redirectUri, appId },
    )
    expect(result).toEqual({ appId, appName: 'TikTok Test App', account: '@tinykicks' })

    const row = await connection()
    expect((await assetOf(db, 'tiktok_account', openId)).appId).toBe(appId)
    expect(row.accessTokenEnc).not.toContain('act.')
    expect(secrets.decrypt(row.refreshTokenEnc ?? '')).toBe(tiktok.state.refreshToken)
    expect(row.scopes).toContain('video.list')
    expect(row.refreshExpiresAt).toBeInstanceOf(Date)

    // Pretend it was connected on the morning of Nov 10, with a token that has since expired.
    await db
      .update(connections)
      .set({ createdAt: new Date('2026-11-10T08:00:00Z'), expiresAt: new Date('2026-11-10T10:00:00Z') })
      .where(eq(connections.id, row.id))
  })

  it('takes the first snapshot on the day it is connected, with each video on its post day', async () => {
    const connector = createTikTokConnector({ fetch: tiktok.impl, env, now: at('2026-11-10T09:00:00Z') })
    expect(await connector.isConfigured(await app(), scope)).toBe(true)

    await connector.sync({ ...scope, app: await app(), range: { from: '2026-11-04', to: '2026-11-10' }, log, secrets })

    const saved = await db.select().from(posts).where(eq(posts.appId, appId)).orderBy(posts.publishedAt)
    expect(saved.map((p) => [p.caption, p.views])).toEqual([
      [`Video ${openId}-v1`, 50_000],
      [`Video ${openId}-v2`, 8_000],
    ])
    // No daily gain yet, but the history is there: each video's views on the day it went up, and
    // zero on the days between with no post, through the connection day.
    const views = await metric('views')
    expect(nonZero(views)).toEqual(history)
    expect(views).toHaveLength(41)
    expect(views[1]).toEqual({ date: '2026-10-02', value: 0 })
    expect(await metric('followers')).toEqual([{ date: '2026-11-10', value: 1200 }])
    // Every row is the account's own.
    const accounts = await db
      .selectDistinct({ connectionId: metricDaily.connectionId })
      .from(metricDaily)
      .where(and(eq(metricDaily.appId, appId), eq(metricDaily.source, 'tiktok')))
    expect(accounts).toEqual([{ connectionId: (await connection()).id }])
    // Real daily views begin the day after the connection.
    expect(await tiktokDailyFrom(scope, appId)).toBe('2026-11-11')
  })

  it('refreshes the expired token, keeps the new refresh token, and derives the next day', async () => {
    tiktok.state.videos[0]!.view_count = 50_400
    tiktok.state.videos[1]!.view_count = 8_100
    tiktok.state.videos.push({
      id: `${openId}-v3`,
      create_time: Date.parse('2026-11-11T07:00:00Z') / 1000,
      view_count: 2_500,
    })
    const before = tiktok.state.refreshToken

    const connector = createTikTokConnector({ fetch: tiktok.impl, env, now: at('2026-11-11T21:00:00Z') })
    await connector.sync({ ...scope, app: await app(), range: { from: '2026-11-05', to: '2026-11-11' }, log, secrets })

    const row = await connection()
    expect(tiktok.state.refreshToken).not.toBe(before)
    expect(secrets.decrypt(row.refreshTokenEnc ?? '')).toBe(tiktok.state.refreshToken)
    expect(row.status).toBe('ok')
    expect(row.expiresAt).toEqual(new Date('2026-11-11T23:00:00Z'))

    // 400 + 100 of growth on the old videos, plus all 2,500 of the one posted that day.
    expect(nonZero(await metric('views'))).toEqual([...history, { date: '2026-11-11', value: 3_000 }])

    const snapshots = await db
      .select({ date: postSnapshots.date })
      .from(postSnapshots)
      .innerJoin(posts, eq(posts.id, postSnapshots.postId))
      .where(eq(posts.appId, appId))
    expect(snapshots).toHaveLength(5)
  })

  it('lists the posts of a range, newest first', async () => {
    const listed = await listPosts.handler(scope, { appId, from: '2026-11-01', to: '2026-11-30', limit: 50 })
    expect(listed.map((p) => p.views)).toEqual([2_500, 8_100])
    expect(listed[0]).toMatchObject({ platform: 'tiktok', publishedAt: '2026-11-11T07:00:00.000Z' })
  })

  it('asks for the account to be connected again when TikTok rejects the refresh token', async () => {
    tiktok.state.rejectRefresh = true
    const connector = createTikTokConnector({ fetch: tiktok.impl, env, now: at('2026-11-13T09:00:00Z') })

    await expect(
      connector.sync({ ...scope, app: await app(), range: { from: '2026-11-07', to: '2026-11-13' }, log, secrets }),
    ).rejects.toThrow(/1 of 1 TikTok accounts failed/)
    expect((await connection()).status).toBe('needs_reauth')
    // Days already derived stay; the days without a reading stay empty instead of turning to 0.
    const views = await metric('views')
    expect(nonZero(views)).toEqual([...history, { date: '2026-11-11', value: 3_000 }])
    expect(views.at(-1)?.date).toBe('2026-11-11')
  })

  it('moves the daily numbers with the account, and a sync of the new app keeps them', async () => {
    const before = await metric('views')
    await db.insert(apps).values({ organizationId: scope.organizationId, id: movedTo, name: 'TikTok Moved To' })
    await assignAsset(scope, { assetId: (await assetOf(db, 'tiktok_account', openId)).id, appId: movedTo })
    expect(await metric('views')).toEqual([])
    const moved = () =>
      db
        .select({ date: metricDaily.date, value: metricDaily.value })
        .from(metricDaily)
        .where(and(eq(metricDaily.appId, movedTo), eq(metricDaily.source, 'tiktok'), eq(metricDaily.metric, 'views')))
        .orderBy(metricDaily.date)
    expect(await moved()).toEqual(before)

    // The account still has to be connected again, so its posts are not read and stay on the old
    // app for now. Its days are recomputed from them all the same, on the new app only.
    const [target] = await db.select().from(apps).where(eq(apps.id, movedTo))
    const connector = createTikTokConnector({ fetch: tiktok.impl, env, now: at('2026-11-14T09:00:00Z') })
    await expect(
      connector.sync({ ...scope, app: target!, range: { from: '2026-11-08', to: '2026-11-14' }, log, secrets }),
    ).rejects.toThrow(/1 of 1 TikTok accounts failed/)
    await connector.sync({ ...scope, app: await app(), range: { from: '2026-11-08', to: '2026-11-14' }, log, secrets })
    expect(await moved()).toEqual(before)
    expect(await metric('views')).toEqual([])
  })
})

describe.skipIf(!url)('TikTok answering without view counts, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  let scope: Scope
  const secrets = createSecrets('d'.repeat(64))
  const warnings: string[] = []
  const log = { info() {}, warn: (message: string) => void warnings.push(message), error() {} }
  const appId = randomUUID()
  const openId = `open-${randomUUID().slice(0, 8)}`
  const tiktok = fakeTikTok(openId)
  const older = `${openId}-v1`
  const spring = `${openId}-v3`
  const at = (iso: string) => () => new Date(iso)
  const nonZero = (rows: { date: string; value: number }[]) => rows.filter((row) => row.value !== 0)

  const sync = async (iso: string) => {
    const [app] = await db.select().from(apps).where(eq(apps.id, appId))
    const connector = createTikTokConnector({ fetch: tiktok.impl, env, now: at(iso) })
    await connector.sync({ ...scope, app: app!, range: { from: '2026-11-04', to: iso.slice(0, 10) }, log, secrets })
  }
  const dailyViews = () =>
    db
      .select({ date: metricDaily.date, value: metricDaily.value })
      .from(metricDaily)
      .where(and(eq(metricDaily.appId, appId), eq(metricDaily.source, 'tiktok'), eq(metricDaily.metric, 'views')))
      .orderBy(metricDaily.date)
  const saved = async (externalId: string) => {
    const [post] = await db.select().from(posts).where(and(eq(posts.appId, appId), eq(posts.externalId, externalId)))
    if (!post) return null
    const snapshots = await db
      .select({ date: postSnapshots.date, views: postSnapshots.views })
      .from(postSnapshots)
      .where(eq(postSnapshots.postId, post.id))
      .orderBy(postSnapshots.date)
    return { views: post.views, snapshots }
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, 'tiktok-readings')
    await db.insert(apps).values({ organizationId: scope.organizationId, id: appId, name: 'Readings Test App' })
    await connectTikTok(
      { ...scope, secrets, env, fetch: tiktok.impl },
      { code: 'good-code', redirectUri: 'https://dash.example/connect/tiktok/callback', appId },
    )
    // Connected on the morning of Nov 10, with a token that expires soon after.
    await db
      .update(connections)
      .set({ createdAt: new Date('2026-11-10T08:00:00Z'), expiresAt: new Date('2026-11-10T10:00:00Z') })
      .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.externalAccountId, openId)))
    tiktok.state.videos[0]!.like_count = 900
    // A video from the spring that nobody has liked.
    tiktok.state.videos.push({ id: spring, create_time: Date.parse('2026-04-02T12:00:00Z') / 1000, view_count: 80_000 })
  })

  afterAll(async () => {
    await db.delete(assets).where(and(eq(assets.organizationId, scope.organizationId), eq(assets.externalId, openId)))
    await db.delete(apps).where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, appId)))
    await db
      .delete(connections)
      .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.externalAccountId, openId)))
    await sql.end({ timeout: 5 })
  })

  it('asks again for the videos the list gives no views for, and saves the second answer', async () => {
    // The list says zero for two watched videos. Asked for by id, one has its real total. The
    // other is still zero: with no likes and nothing stored, it looks like a video nobody has
    // watched, so the zero is saved.
    tiktok.state.listSays.set(older, { view_count: 0 })
    tiktok.state.listSays.set(spring, { view_count: 0 })
    tiktok.state.querySays.set(spring, { view_count: 0 })

    await sync('2026-11-10T09:00:00Z')

    expect(tiktok.state.queried).toEqual([[older, spring]])
    expect((await saved(older))?.views).toBe(50_000)
    expect((await saved(spring))?.snapshots).toEqual([{ date: '2026-11-10', views: 0 }])
    expect(nonZero(await dailyViews())).toEqual([
      { date: '2026-10-01', value: 50_000 },
      { date: '2026-11-01', value: 8_000 },
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('2 of 3 videos came without views (0 with no count, 2 with zero)')
    expect(warnings[0]).toContain('1 had views, 0 were not saved')
  })

  it('puts a total that follows a zero on the post day, and keeps what is stored for a video without a count', async () => {
    tiktok.state.listSays.clear()
    tiktok.state.querySays.clear()
    tiktok.state.videos[1]!.view_count = 8_100
    // Its real total is 50,400 by now, but neither answer has a count for it.
    tiktok.state.listSays.set(older, { view_count: null })
    tiktok.state.querySays.set(older, { view_count: null })

    await sync('2026-11-11T21:00:00Z')

    // The stored total stays, with no reading for the day.
    expect(await saved(older)).toEqual({ views: 50_000, snapshots: [{ date: '2026-11-10', views: 50_000 }] })
    // The spring video's 80,000 is its history, not what it gained in a day.
    expect(nonZero(await dailyViews())).toEqual([
      { date: '2026-04-02', value: 80_000 },
      { date: '2026-10-01', value: 50_000 },
      { date: '2026-11-01', value: 8_000 },
      { date: '2026-11-11', value: 100 },
    ])
    expect(warnings.at(-1)).toContain('1 of 3 videos came without views (1 with no count, 0 with zero)')
    expect(warnings.at(-1)).toContain('0 had views, 1 were not saved')
  })

  it('shares out what the video gained over the days it was not read', async () => {
    tiktok.state.listSays.clear()
    tiktok.state.querySays.clear()
    tiktok.state.videos[0]!.view_count = 50_700
    tiktok.state.videos[1]!.view_count = 8_150
    tiktok.state.videos[2]!.view_count = 80_500
    const queries = tiktok.state.queried.length

    await sync('2026-11-12T21:00:00Z')

    // Every video came with views, so nothing was asked for again.
    expect(tiktok.state.queried).toHaveLength(queries)
    const views = await dailyViews()
    // 700 over two days for the older video; 100 and then 50 for the newer one; 500 for spring.
    expect(nonZero(views)).toEqual([
      { date: '2026-04-02', value: 80_000 },
      { date: '2026-10-01', value: 50_000 },
      { date: '2026-11-01', value: 8_000 },
      { date: '2026-11-11', value: 450 },
      { date: '2026-11-12', value: 900 },
    ])
    // Every view once: the three videos' latest totals.
    expect(views.reduce((sum, row) => sum + row.value, 0)).toBe(50_700 + 8_150 + 80_500)
  })
})

describe.skipIf(!url)('the same TikTok account in two organizations', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const secrets = createSecrets('d'.repeat(64))
  const log = { info() {}, warn() {}, error() {} }
  // Each organization has its own app for the account; app ids are unique across organizations.
  const xAppId = randomUUID()
  const yAppId = randomUUID()
  const openId = `open-shared-${randomUUID().slice(0, 8)}`
  const redirectUri = 'https://dash.example/connect/tiktok/callback'
  const now = () => new Date('2026-11-10T09:00:00Z')
  let x: Scope
  let y: Scope
  const appIdIn = ({ organizationId }: Scope) => (organizationId === x.organizationId ? xAppId : yAppId)

  const rowsOf = async (scope: Scope) => {
    const { organizationId } = scope
    const appId = appIdIn(scope)
    return {
      connections: await db
        .select()
        .from(connections)
        .where(and(eq(connections.organizationId, organizationId), eq(connections.externalAccountId, openId))),
      assets: await db.select().from(assets).where(and(eq(assets.organizationId, organizationId), eq(assets.externalId, openId))),
      // Ordered, so that the same rows always compare equal.
      posts: await db
        .select()
        .from(posts)
        .where(and(eq(posts.organizationId, organizationId), eq(posts.appId, appId)))
        .orderBy(posts.externalId),
      metrics: await db
        .select()
        .from(metricDaily)
        .where(and(eq(metricDaily.organizationId, organizationId), eq(metricDaily.appId, appId)))
        .orderBy(metricDaily.date, metricDaily.source, metricDaily.metric, metricDaily.dimension),
    }
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
    x = await testOrganization(db, 'tiktok-x')
    y = await testOrganization(db, 'tiktok-y')
    // An app with the same name in both.
    await db.insert(apps).values([
      { organizationId: x.organizationId, id: xAppId, name: 'Kicks' },
      { organizationId: y.organizationId, id: yAppId, name: 'Kicks' },
    ])
  })
  afterAll(async () => {
    for (const scope of [x, y]) {
      await db.delete(assets).where(and(eq(assets.organizationId, scope.organizationId), eq(assets.externalId, openId)))
      await db.delete(apps).where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, appIdIn(scope))))
      await db.delete(connections).where(and(eq(connections.organizationId, scope.organizationId), eq(connections.externalAccountId, openId)))
    }
    await sql.end()
  })

  it('connects and syncs it in each without touching the other', async () => {
    const inX = fakeTikTok(openId)
    const inY = fakeTikTok(openId)
    await connectTikTok({ ...x, secrets, fetch: inX.impl, env }, { code: 'good-code', redirectUri, appId: xAppId })
    const yBefore = await rowsOf(y)
    expect(yBefore.connections).toHaveLength(0)

    const connector = createTikTokConnector({ fetch: inX.impl, env, now, sleep: async () => {} })
    const [xApp] = await db.select().from(apps).where(and(eq(apps.organizationId, x.organizationId), eq(apps.id, xAppId)))
    await connector.sync({ ...x, app: xApp!, range: { from: '2026-11-03', to: '2026-11-09' }, log, secrets })
    expect(await rowsOf(y)).toEqual(yBefore)

    await connectTikTok({ ...y, secrets, fetch: inY.impl, env }, { code: 'good-code', redirectUri, appId: yAppId })
    const xAfterSync = await rowsOf(x)
    const [yApp] = await db.select().from(apps).where(and(eq(apps.organizationId, y.organizationId), eq(apps.id, yAppId)))
    await createTikTokConnector({ fetch: inY.impl, env, now, sleep: async () => {} }).sync({
      ...y,
      app: yApp!,
      range: { from: '2026-11-03', to: '2026-11-09' },
      log,
      secrets,
    })
    // Y's connect and sync left X's rows exactly as they were.
    expect(await rowsOf(x)).toEqual(xAfterSync)

    const [inXRows, inYRows] = [await rowsOf(x), await rowsOf(y)]
    for (const [rows, appId] of [[inXRows, xAppId], [inYRows, yAppId]] as const) {
      expect(rows.connections).toHaveLength(1)
      expect(rows.assets).toMatchObject([{ appId }])
      expect(rows.posts.map((post) => post.externalId).sort()).toEqual([`${openId}-v1`, `${openId}-v2`])
    }
    // Two accounts, each with its own tokens and its own posts.
    expect(inXRows.connections[0]!.id).not.toBe(inYRows.connections[0]!.id)
    expect(inXRows.assets[0]!.connectionId).toBe(inXRows.connections[0]!.id)
    expect(inYRows.assets[0]!.connectionId).toBe(inYRows.connections[0]!.id)
    expect(inXRows.posts.every((post) => post.connectionId === inXRows.connections[0]!.id)).toBe(true)
  })
})
