import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DELETE_AFTER_DAYS, WARN_DAYS_BEFORE } from '../connectors/access.js'
import { createYouTubeClient } from '../connectors/youtube/client.js'
import { requireYouTubeConfig } from '../connectors/youtube/config.js'
import { createYouTubeConnector, refreshStoredVideos } from '../connectors/youtube/connector.js'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, assets, connections, member, metricDaily, organization, postSnapshots, posts, syncRuns, user, type Connection } from '../db/schema.js'
import { createSecrets } from '../lib/crypto.js'
import { todayUtc } from '../lib/dates.js'
import type { MailMessage } from '../mail/mailer.js'
import type { MailKind, Outbox } from '../mail/outbox.js'
import type { Scope } from '../organizations/scope.js'
import { connectYouTube } from '../services/connect-youtube.js'
import { testDatabaseUrl } from '../test/database.js'
import { testOrganization } from '../test/organizations.js'
import { listAccounts } from '../queries/list-accounts.js'
import { HOUSEKEEPING, housekeep, housekeepIfDue, type HousekeepingDeps } from './housekeeping.js'
import { withOrganizationLock } from './runner.js'
import { SCHEDULED } from './schedule.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

const DAY = 86_400_000
const HOUR = 3_600_000

/** Every provider points at a stand-in. Invented values only. */
const env = {
  GOOGLE_OAUTH_CLIENT_ID: 'test-google-client',
  GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-secret',
  GOOGLE_TOKEN_URL: 'https://google.test/token',
  YOUTUBE_DATA_URL: 'https://youtube.test/v3',
  YOUTUBE_ANALYTICS_URL: 'https://analytics.test/v2',
  TIKTOK_CLIENT_KEY: 'test-tiktok-key',
  TIKTOK_CLIENT_SECRET: 'test-tiktok-secret',
  TIKTOK_API_URL: 'https://tiktok.test',
  META_APP_ID: 'test-meta-app',
  META_APP_SECRET: 'test-meta-secret',
  META_GRAPH_URL: 'https://graph.test',
} as NodeJS.ProcessEnv

/**
 * What the stand-in providers answer, set per test. Each account is told apart by its token: a
 * token or key ending in `-gone` is refused as the provider refuses a withdrawn authorisation,
 * one ending in `-down` meets an outage, `-rate` a rate limit, and anything else works.
 */
interface World {
  /** Video ids YouTube no longer returns. */
  goneVideos: Set<string>
  /** How `videos.list` answers: whole, failing, or in a shape that may not be whole. */
  videos: 'ok' | 'error' | 'no-items' | 'more-pages'
  /** The channel the stand-in sign-in picks. */
  channelId: string
}

function providers(world: World) {
  const calls: string[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const target = new URL(String(input))
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    const form = new URLSearchParams(String(init?.body ?? ''))
    const bearer = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? ''
    const fate = (token: string) => (/-gone$/.test(token) ? 'gone' : /-down$/.test(token) ? 'down' : /-rate$/.test(token) ? 'rate' : 'ok')
    calls.push(`${target.host}${target.pathname} ${bearer || target.searchParams.get('access_token') || form.get('refresh_token') || ''}`)

    if (target.host === 'google.test') {
      if (form.get('grant_type') === 'authorization_code') {
        return json({ access_token: 'yt-access-new', refresh_token: 'yt-refresh-new', expires_in: 3599, scope: 'a b' })
      }
      const refresh = form.get('refresh_token') ?? ''
      if (fate(refresh) === 'gone') return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400)
      if (fate(refresh) === 'down') return json({ error: 'internal_failure' }, 503)
      return json({ access_token: `yt-access-for-${refresh}`, expires_in: 3599 })
    }
    if (target.host === 'youtube.test') {
      if (fate(bearer) === 'gone') return json({ error: { message: 'Invalid Credentials', errors: [{ reason: 'authError' }] } }, 401)
      if (target.pathname === '/v3/channels') {
        return json({ items: [{ id: world.channelId, snippet: { title: 'Invented channel' }, statistics: { subscriberCount: '10' }, contentDetails: { relatedPlaylists: { uploads: `UU-${world.channelId}` } } }] })
      }
      if (target.pathname === '/v3/playlistItems') {
        return json({ items: [{ contentDetails: { videoId: 'listed', videoPublishedAt: new Date(Date.now() - 2 * DAY).toISOString() } }] })
      }
      if (target.pathname === '/v3/videos') {
        if (world.videos === 'error') return json({ error: { message: 'Backend Error', errors: [{ reason: 'backendError' }] } }, 500)
        if (world.videos === 'no-items') return json({ kind: 'youtube#videoListResponse' })
        const ids = (target.searchParams.get('id') ?? '').split(',').filter((id) => !world.goneVideos.has(id))
        const items = ids.map((id) => ({
          id,
          snippet: { title: `Title of ${id}`, publishedAt: '2024-05-01T10:00:00Z' },
          statistics: { viewCount: '900', likeCount: '30', commentCount: '4' },
          contentDetails: { duration: 'PT1M' },
        }))
        return json({ items, ...(world.videos === 'more-pages' ? { nextPageToken: 'next' } : {}) })
      }
    }
    if (target.host === 'analytics.test') return json({ columnHeaders: [{ name: 'day' }, { name: 'views' }], rows: [] })
    if (target.host === 'tiktok.test') {
      if (target.pathname === '/v2/oauth/token/') {
        const refresh = form.get('refresh_token') ?? ''
        if (fate(refresh) === 'gone') return json({ error: 'invalid_grant', error_description: 'Refresh token is invalid or expired.' }, 400)
        return json({ access_token: 'tt-access-renewed', expires_in: 86400, refresh_token: 'tt-refresh-renewed', open_id: 'x', scope: 'user.info.basic' })
      }
      if (fate(bearer) === 'gone') return json({ error: { code: 'access_token_invalid', message: 'The access token is invalid or not found.' } }, 401)
      if (fate(bearer) === 'down') return json({ error: { code: 'internal_error', message: 'Something went wrong.' } }, 500)
      return json({ data: { user: { open_id: 'x', display_name: 'Invented' } }, error: { code: 'ok', message: '' } })
    }
    if (target.host === 'graph.test') {
      const token = target.searchParams.get('access_token') ?? ''
      if (fate(token) === 'gone') return json({ error: { message: 'Error validating access token', code: 190 } }, 400)
      if (fate(token) === 'rate') return json({ error: { message: 'Application request limit reached', code: 4 } }, 400)
      return json({ id: target.pathname.split('/').at(-1), username: 'invented' })
    }
    if (target.host === 'api.revenuecat.com') {
      if (fate(bearer) === 'gone') return json({ type: 'authentication_error', message: 'Invalid API key.' }, 401)
      if (fate(bearer) === 'down') return json({ type: 'server_error', message: 'Internal error.' }, 500)
      return json({ items: [{ id: 'proj-invented', name: 'Invented project' }], next_page: null })
    }
    return json({ error: { message: 'not found' } }, 404)
  }) as typeof fetch
  return { calls, impl }
}

/** A stand-in outbox that keeps what it is handed. */
function outbox() {
  const sent: { kind: MailKind; message: MailMessage }[] = []
  const box: Outbox = {
    send: (kind, message) => {
      sent.push({ kind, message })
      return true
    },
    hasRoom: () => true,
  }
  return { sent, box }
}

describe.skipIf(!url)('Daily housekeeping, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const secrets = createSecrets('e'.repeat(64))
  const log = { info() {}, warn() {}, error() {} }
  const tag = randomUUID().slice(0, 8)
  const world: World = { goneVideos: new Set(), videos: 'ok', channelId: `UC-${tag}` }
  let fake = providers(world)
  let mail = outbox()
  let a: Scope
  let b: Scope
  let c: Scope
  let appA: string
  let appB: string
  const users: string[] = []

  const deps = (overrides: Partial<HousekeepingDeps> = {}): HousekeepingDeps => ({
    db,
    sql,
    log,
    secrets,
    env,
    fetch: fake.impl,
    sleep: async () => {},
    outbox: mail.box,
    publicUrl: 'https://apphq.example.com',
    ...overrides,
  })

  async function connection(scope: Scope, values: Partial<typeof connections.$inferInsert> & { provider: string }) {
    const [row] = await db
      .insert(connections)
      .values({ organizationId: scope.organizationId, externalAccountId: `${values.provider}-${randomUUID().slice(0, 8)}`, ...values })
      .returning()
    return row!
  }

  /** A YouTube channel whose stored access token has run out, so every check refreshes it. */
  const channel = (scope: Scope, refresh: string, values: Partial<typeof connections.$inferInsert> = {}) =>
    connection(scope, {
      provider: 'youtube',
      displayName: `@channel-${refresh}`,
      refreshTokenEnc: secrets.encrypt(refresh),
      accessTokenEnc: secrets.encrypt('yt-access-stale'),
      expiresAt: new Date(0),
      ...values,
    })

  /** A stored video, last read eight days ago unless said otherwise: due for its weekly reading. */
  async function video(scope: Scope, values: { appId: string; connectionId: string; externalId: string; updatedAt?: Date }) {
    const [row] = await db
      .insert(posts)
      .values({ organizationId: scope.organizationId, platform: 'youtube', publishedAt: new Date('2024-05-01T10:00:00Z'), views: 100, updatedAt: new Date(Date.now() - 8 * DAY), ...values })
      .returning()
    await db.insert(postSnapshots).values({ organizationId: scope.organizationId, postId: row!.id, date: '2026-11-01', views: 100, likes: 1, comments: 0, shares: 0 })
    return row!
  }

  async function dailyNumber(scope: Scope, values: { appId: string; connectionId: string; source: string }) {
    await db.insert(metricDaily).values({ organizationId: scope.organizationId, date: '2026-10-01', metric: 'views', value: 42, ...values })
  }

  const row = async (id: string): Promise<Connection | undefined> => (await db.select().from(connections).where(eq(connections.id, id)))[0]

  const videosOf = async (connectionId: string) =>
    (await db.select({ externalId: posts.externalId, views: posts.views }).from(posts).where(eq(posts.connectionId, connectionId))).sort((x, y) =>
      x.externalId.localeCompare(y.externalId),
    )

  /** Takes an organization back to one app and nothing connected. */
  async function emptyOrganization(scope: Scope) {
    await db.delete(apps).where(eq(apps.organizationId, scope.organizationId))
    await db.delete(assets).where(eq(assets.organizationId, scope.organizationId))
    await db.delete(syncRuns).where(eq(syncRuns.organizationId, scope.organizationId))
    await db.delete(connections).where(eq(connections.organizationId, scope.organizationId))
    // Another test file syncs every organization that is due; a sync that just finished keeps
    // these out of it.
    await db.insert(syncRuns).values({ organizationId: scope.organizationId, source: SCHEDULED, status: 'ok', finishedAt: new Date() })
    const [made] = await db.insert(apps).values({ organizationId: scope.organizationId, name: 'Invented app' }).returning({ id: apps.id })
    return made!.id
  }

  async function addMember(scope: Scope, role: string) {
    const [made] = await db.insert(user).values({ name: `Invented ${role}`, email: `${role}-${tag}-${scope.organizationId.slice(0, 4)}@example.com` }).returning({ id: user.id })
    users.push(made!.id)
    await db.insert(member).values({ organizationId: scope.organizationId, userId: made!.id, role })
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
    a = await testOrganization(db, `housekeeping-a-${tag}`)
    b = await testOrganization(db, `housekeeping-b-${tag}`)
    c = await testOrganization(db, `housekeeping-c-${tag}`)
    await addMember(a, 'owner')
    await addMember(a, 'admin')
    await addMember(a, 'member')
    // Organization B has only a plain member: nobody to write to.
    await addMember(b, 'member')
  })

  beforeEach(async () => {
    world.goneVideos = new Set()
    world.videos = 'ok'
    fake = providers(world)
    mail = outbox()
    appA = await emptyOrganization(a)
    appB = await emptyOrganization(b)
  })

  afterAll(async () => {
    for (const scope of [a, b, c]) {
      await emptyOrganization(scope)
      await db.delete(apps).where(eq(apps.organizationId, scope.organizationId))
      await db.delete(syncRuns).where(eq(syncRuns.organizationId, scope.organizationId))
      await db.delete(organization).where(eq(organization.id, scope.organizationId))
    }
    for (const id of users) await db.delete(user).where(eq(user.id, id))
    await sql.end({ timeout: 5 })
  })

  describe('the access check', () => {
    it('marks only the providers’ real authorisation losses as lost', async () => {
      const ytOk = await channel(a, 'yt-refresh-ok', { status: 'error' })
      const ytGone = await channel(a, 'yt-refresh-gone')
      const ytDown = await channel(a, 'yt-refresh-down')
      const future = new Date(Date.now() + DAY)
      const ttOk = await connection(a, { provider: 'tiktok', accessTokenEnc: secrets.encrypt('tt-access-ok'), expiresAt: future, refreshTokenEnc: secrets.encrypt('tt-refresh-ok') })
      const ttGone = await connection(a, { provider: 'tiktok', accessTokenEnc: secrets.encrypt('tt-access-gone'), expiresAt: future, refreshTokenEnc: secrets.encrypt('tt-refresh-gone') })
      const ttDown = await connection(a, { provider: 'tiktok', accessTokenEnc: secrets.encrypt('tt-access-down'), expiresAt: future, refreshTokenEnc: secrets.encrypt('tt-refresh-ok') })
      const fbGone = await connection(a, { provider: 'facebook', accessTokenEnc: secrets.encrypt('fb-page-gone') })
      const fbRate = await connection(a, { provider: 'facebook', accessTokenEnc: secrets.encrypt('fb-page-rate') })
      // The Page token is refused, the person's token still works: as the connector, that is access.
      const igFallback = await connection(a, { provider: 'instagram', accessTokenEnc: secrets.encrypt('ig-page-gone'), refreshTokenEnc: secrets.encrypt('ig-user-ok') })
      const rcGone = await connection(a, { provider: 'revenuecat', accessTokenEnc: secrets.encrypt('rc-key-gone') })
      const rcDown = await connection(a, { provider: 'revenuecat', accessTokenEnc: secrets.encrypt('rc-key-down') })
      // Read by the sync an hour ago: no call. A key source: never checked here.
      const synced = await channel(a, 'yt-refresh-synced', { lastSyncedAt: new Date(Date.now() - HOUR) })
      const store = await connection(a, { provider: 'app_store', accessTokenEnc: secrets.encrypt('as-key-gone'), status: 'error' })

      const now = new Date()
      const summary = await housekeep(deps(), a.organizationId, now)
      expect(summary).toMatchObject({ checked: 11, lost: 4 })

      const states = async (...rows: Connection[]) => Promise.all(rows.map(async (one) => (await row(one.id))?.status))
      expect(await states(ytOk, ttOk, igFallback)).toEqual(['ok', 'ok', 'ok'])
      expect(await states(ytGone, ttGone, fbGone, rcGone)).toEqual(['needs_reauth', 'needs_reauth', 'needs_reauth', 'needs_reauth'])
      expect(await states(ytDown, ttDown, fbRate, rcDown)).toEqual(['error', 'error', 'error', 'error'])
      expect(await states(synced, store)).toEqual(['ok', 'error'])
      expect((await row(ytGone.id))?.accessLostAt?.getTime()).toBe(now.getTime())
      expect((await row(ytDown.id))?.accessLostAt).toBeNull()
      expect(fake.calls.some((call) => call.endsWith('yt-refresh-synced') || call.includes('as-key'))).toBe(false)
    })

    it('sets the lost date once, keeps it on an outage, and clears it when access works again', async () => {
      const lostAt = new Date(Date.now() - 10 * DAY)
      const gone = await channel(a, 'yt-refresh-gone', { status: 'needs_reauth', accessLostAt: lostAt })
      const down = await channel(a, 'yt-refresh-down', { status: 'needs_reauth', accessLostAt: lostAt })
      const back = await channel(a, 'yt-refresh-back', { status: 'needs_reauth', accessLostAt: lostAt, lostNoticeSentAt: lostAt })

      await housekeep(deps({ outbox: null }), a.organizationId, new Date())
      expect(await row(gone.id)).toMatchObject({ status: 'needs_reauth', accessLostAt: lostAt })
      expect(await row(down.id)).toMatchObject({ status: 'needs_reauth', accessLostAt: lostAt })
      expect(await row(back.id)).toMatchObject({ status: 'ok', accessLostAt: null, lostNoticeSentAt: null })
    })

    it('a sync that finds access gone sets the date too, and connecting again clears it', async () => {
      const lost = await channel(a, 'yt-refresh-gone', { externalAccountId: world.channelId })
      await db.insert(assets).values({ organizationId: a.organizationId, kind: 'youtube_channel', externalId: world.channelId, name: 'Invented', appId: appA, connectionId: lost.id })
      const [app] = await db.select().from(apps).where(eq(apps.id, appA))
      const connector = createYouTubeConnector({ env, fetch: fake.impl })
      await expect(connector.sync({ ...a, app: app!, range: { from: '2026-11-01', to: '2026-11-02' }, log, secrets })).rejects.toThrow()
      const after = await row(lost.id)
      expect(after?.status).toBe('needs_reauth')
      expect(after?.accessLostAt).toBeInstanceOf(Date)

      await connectYouTube({ ...a, secrets, env, fetch: fake.impl }, { code: 'invented-code', redirectUri: 'https://apphq.example.com/cb' })
      expect(await row(lost.id)).toMatchObject({ status: 'ok', accessLostAt: null, lostNoticeSentAt: null, deletionNoticeSentAt: null })
    })
  })

  describe('deleting a lost YouTube channel', () => {
    it('deletes its data 28 days after access was lost, not before, and only YouTube’s', async () => {
      const lostAt = new Date(Date.now() - (DELETE_AFTER_DAYS - 1) * DAY)
      const yt = await channel(a, 'yt-refresh-gone', { status: 'needs_reauth', accessLostAt: lostAt })
      await video(a, { appId: appA, connectionId: yt.id, externalId: `v-${tag}` })
      await dailyNumber(a, { appId: appA, connectionId: yt.id, source: 'youtube' })
      // TikTok lost for 60 days keeps everything.
      const tt = await connection(a, { provider: 'tiktok', status: 'needs_reauth', accessLostAt: new Date(Date.now() - 60 * DAY), refreshTokenEnc: secrets.encrypt('tt-refresh-gone') })
      await db.insert(posts).values({ organizationId: a.organizationId, platform: 'tiktok', externalId: `t-${tag}`, appId: appA, connectionId: tt.id, publishedAt: new Date() })
      await dailyNumber(a, { appId: appA, connectionId: tt.id, source: 'tiktok' })
      // Organization B's channel, lost long ago, is never touched from A.
      const other = await channel(b, 'yt-refresh-gone', { status: 'needs_reauth', accessLostAt: new Date(Date.now() - 40 * DAY) })
      await video(b, { appId: appB, connectionId: other.id, externalId: `v-${tag}` })

      expect((await housekeep(deps(), a.organizationId, new Date())).deleted).toBe(0)
      expect(await row(yt.id)).toBeDefined()

      const later = new Date(Date.now() + DAY + 60_000)
      expect((await housekeep(deps(), a.organizationId, later)).deleted).toBe(1)
      expect(await row(yt.id)).toBeUndefined()
      expect(await db.select().from(posts).where(eq(posts.connectionId, yt.id))).toEqual([])
      expect(await db.select().from(metricDaily).where(and(eq(metricDaily.organizationId, a.organizationId), eq(metricDaily.source, 'youtube')))).toEqual([])

      expect(await row(tt.id)).toMatchObject({ status: 'needs_reauth' })
      expect(await db.select().from(posts).where(eq(posts.connectionId, tt.id))).toHaveLength(1)
      expect(await db.select().from(metricDaily).where(eq(metricDaily.connectionId, tt.id))).toHaveLength(1)
      expect(await row(other.id)).toBeDefined()
      expect(await videosOf(other.id)).toHaveLength(1)
      // The grant is already gone: nothing is revoked.
      expect(fake.calls.some((call) => call.includes('revoke'))).toBe(false)
    })

    it('keeps a channel whose access works again on the day', async () => {
      const yt = await channel(a, 'yt-refresh-back', { status: 'needs_reauth', accessLostAt: new Date(Date.now() - 30 * DAY) })
      expect((await housekeep(deps(), a.organizationId, new Date())).deleted).toBe(0)
      expect(await row(yt.id)).toMatchObject({ status: 'ok', accessLostAt: null })
    })
  })

  describe('the notices', () => {
    const lostChannel = (lostAt: Date) => channel(a, 'yt-refresh-gone', { status: 'needs_reauth', accessLostAt: lostAt, displayName: '@invented-channel' })

    it('tells the owners and admins once when access is lost, naming the channel, the day and the page', async () => {
      const lostAt = new Date('2026-11-29T09:00:00Z')
      const yt = await lostChannel(lostAt)
      const now = new Date(lostAt.getTime() + HOUR)
      await housekeep(deps(), a.organizationId, now)

      expect(mail.sent.map((one) => one.kind)).toEqual(['access lost notice', 'access lost notice'])
      expect(mail.sent.map((one) => one.message.to).sort()).toEqual([`admin-${tag}-${a.organizationId.slice(0, 4)}@example.com`, `owner-${tag}-${a.organizationId.slice(0, 4)}@example.com`])
      const [first] = mail.sent
      expect(first!.message.subject).toBe('AppHQ can no longer read @invented-channel')
      expect(first!.message.text).toContain('on December 27, 2026')
      expect(first!.message.text).toContain('\nhttps://apphq.example.com/settings/integrations/youtube\n')
      expect((await row(yt.id))?.lostNoticeSentAt?.getTime()).toBe(now.getTime())

      // Again, and after a restart (new deps, nothing in memory): nothing more.
      await housekeep(deps(), a.organizationId, new Date(now.getTime() + DAY))
      mail = outbox()
      await housekeep(deps(), a.organizationId, new Date(now.getTime() + 2 * DAY))
      expect(mail.sent).toEqual([])
    })

    it('warns once a week before the deletion', async () => {
      const lostAt = new Date(Date.now() - (DELETE_AFTER_DAYS - WARN_DAYS_BEFORE) * DAY - HOUR)
      const yt = await lostChannel(lostAt)
      await db.update(connections).set({ lostNoticeSentAt: lostAt }).where(eq(connections.id, yt.id))

      await housekeep(deps(), a.organizationId, new Date())
      expect(mail.sent.map((one) => one.kind)).toEqual(['deletion warning', 'deletion warning'])
      expect(mail.sent[0]!.message.subject).toMatch(/^AppHQ deletes the data of @invented-channel on /)

      mail = outbox()
      await housekeep(deps(), a.organizationId, new Date(Date.now() + HOUR))
      expect(mail.sent).toEqual([])
    })

    it('sends only the warning when the first notice is already late', async () => {
      await lostChannel(new Date(Date.now() - 25 * DAY))
      await housekeep(deps(), a.organizationId, new Date())
      expect(mail.sent.map((one) => one.kind)).toEqual(['deletion warning', 'deletion warning'])
    })

    it('sends nothing, and keeps nothing as sent, without a mail server or anyone to write to', async () => {
      const yt = await lostChannel(new Date())
      await housekeep(deps({ outbox: null }), a.organizationId, new Date())
      expect((await row(yt.id))?.lostNoticeSentAt).toBeNull()

      const other = await channel(b, 'yt-refresh-gone', { status: 'needs_reauth', accessLostAt: new Date() })
      await housekeep(deps(), b.organizationId, new Date())
      expect(mail.sent).toEqual([])
      expect((await row(other.id))?.lostNoticeSentAt).toBeNull()
    })

    it('a lost account the dashboard shows says since when, and when a channel’s data goes', async () => {
      const lostAt = new Date('2026-11-29T09:00:00Z')
      await lostChannel(lostAt)
      await connection(a, { provider: 'tiktok', status: 'needs_reauth', accessLostAt: lostAt })
      const families = await listAccounts.handler(a)
      const youtube = families.find((family) => family.family === 'youtube')!.accounts[0]
      const tiktok = families.find((family) => family.family === 'tiktok')!.accounts[0]
      expect(youtube).toMatchObject({ accessLostAt: lostAt.toISOString(), deletesAt: '2026-12-27T09:00:00.000Z' })
      expect(tiktok).toMatchObject({ accessLostAt: lostAt.toISOString(), deletesAt: null })
    })
  })

  describe('keeping stored videos', () => {
    const client = () => createYouTubeClient({ config: requireYouTubeConfig(env), fetch: fake.impl })

    it('refreshes every stored video, 50 to a call, and removes only those YouTube left out', async () => {
      const yt = await channel(a, 'yt-refresh-ok')
      for (let i = 0; i < 52; i++) await video(a, { appId: appA, connectionId: yt.id, externalId: `video-${String(i).padStart(2, '0')}` })
      await dailyNumber(a, { appId: appA, connectionId: yt.id, source: 'youtube' })
      // The same video id in another organization is that organization's.
      const other = await channel(b, 'yt-refresh-ok')
      await video(b, { appId: appB, connectionId: other.id, externalId: 'video-07' })
      world.goneVideos = new Set(['video-07', 'video-50'])

      const result = await refreshStoredVideos(a, { client: client(), token: 'yt-access-ok', connectionId: yt.id, today: '2026-11-29', now: new Date() })
      expect(result).toEqual({ asked: 52, saved: 50, removed: 2 })
      expect(fake.calls.filter((call) => call.startsWith('youtube.test/v3/videos'))).toHaveLength(2)

      const kept = await videosOf(yt.id)
      expect(kept.map((one) => one.externalId)).not.toContain('video-07')
      expect(kept.map((one) => one.externalId)).not.toContain('video-50')
      expect(kept).toHaveLength(50)
      expect(kept.every((one) => one.views === 900)).toBe(true)
      // Their history stays, with today's reading added; the channel's daily numbers are untouched.
      const [kept0] = await db.select().from(posts).where(and(eq(posts.connectionId, yt.id), eq(posts.externalId, 'video-00')))
      const history = await db.select({ date: postSnapshots.date }).from(postSnapshots).where(eq(postSnapshots.postId, kept0!.id))
      expect(history.map((one) => one.date).sort()).toEqual(['2026-11-01', '2026-11-29'])
      expect(await db.select().from(metricDaily).where(eq(metricDaily.connectionId, yt.id))).toHaveLength(1)
      expect(await videosOf(other.id)).toEqual([{ externalId: 'video-07', views: 100 }])
    })

    it.each(['error', 'no-items', 'more-pages'] as const)('removes nothing on an answer that is %s', async (answer) => {
      const yt = await channel(a, 'yt-refresh-ok')
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'kept-1' })
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'kept-2' })
      world.goneVideos = new Set(['kept-1'])
      world.videos = answer
      await expect(refreshStoredVideos(a, { client: client(), token: 'yt-access-ok', connectionId: yt.id, today: '2026-11-29', now: new Date() })).rejects.toThrow()
      expect(await videosOf(yt.id)).toEqual([
        { externalId: 'kept-1', views: 100 },
        { externalId: 'kept-2', views: 100 },
      ])
    })

    it('a sync reads a stored video the listing left out once it is a week old, and removes the ones that are gone', async () => {
      const yt = await channel(a, 'yt-refresh-ok', { externalAccountId: world.channelId })
      await db.insert(assets).values({ organizationId: a.organizationId, kind: 'youtube_channel', externalId: world.channelId, name: 'Invented', appId: appA, connectionId: yt.id })
      const kept = await video(a, { appId: appA, connectionId: yt.id, externalId: 'old-kept' })
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'old-gone' })
      // Read yesterday: not asked about, even though YouTube no longer has it.
      const recent = await video(a, { appId: appA, connectionId: yt.id, externalId: 'old-recent', updatedAt: new Date(Date.now() - DAY) })
      await dailyNumber(a, { appId: appA, connectionId: yt.id, source: 'youtube' })
      world.goneVideos = new Set(['old-gone', 'old-recent'])

      const [app] = await db.select().from(apps).where(eq(apps.id, appA))
      await createYouTubeConnector({ env, fetch: fake.impl }).sync({ ...a, app: app!, range: { from: '2026-11-01', to: '2026-11-02' }, log, secrets })
      expect(await videosOf(yt.id)).toEqual([
        { externalId: 'listed', views: 900 },
        { externalId: 'old-kept', views: 900 },
        { externalId: 'old-recent', views: 100 },
      ])
      expect(fake.calls.filter((call) => call.startsWith('youtube.test/v3/videos')).length).toBe(2)
      const snapshots = async (postId: string) =>
        (await db.select({ date: postSnapshots.date }).from(postSnapshots).where(eq(postSnapshots.postId, postId))).map((one) => one.date).sort()
      expect(await snapshots(kept.id)).toEqual(['2026-11-01', todayUtc()])
      expect(await snapshots(recent.id)).toEqual(['2026-11-01'])
      expect(await db.select().from(metricDaily).where(and(eq(metricDaily.connectionId, yt.id), eq(metricDaily.date, '2026-10-01')))).toHaveLength(1)
    })

    it('the daily check keeps the videos of a channel no app reads', async () => {
      const yt = await channel(a, 'yt-refresh-ok')
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'unlinked-kept' })
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'unlinked-gone' })
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'unlinked-recent', updatedAt: new Date(Date.now() - DAY) })
      world.goneVideos = new Set(['unlinked-gone'])
      await housekeep(deps(), a.organizationId, new Date())
      expect(await videosOf(yt.id)).toEqual([
        { externalId: 'unlinked-kept', views: 900 },
        { externalId: 'unlinked-recent', views: 100 },
      ])
      expect(await row(yt.id)).toMatchObject({ status: 'ok' })
    })

    it('with no video due, the daily check still asks for the channel, and finds a lost token', async () => {
      // A stored access token that has not run out, which YouTube refuses.
      const yt = await channel(a, 'yt-refresh-ok', { accessTokenEnc: secrets.encrypt('yt-access-gone'), expiresAt: new Date(Date.now() + HOUR) })
      await video(a, { appId: appA, connectionId: yt.id, externalId: 'read-yesterday', updatedAt: new Date(Date.now() - DAY) })
      await housekeep(deps({ outbox: null }), a.organizationId, new Date())
      expect(fake.calls.filter((call) => call.startsWith('youtube.test/v3/videos'))).toEqual([])
      expect(fake.calls).toContain('youtube.test/v3/channels yt-access-gone')
      expect(await row(yt.id)).toMatchObject({ status: 'needs_reauth' })
      expect(await videosOf(yt.id)).toEqual([{ externalId: 'read-yesterday', views: 100 }])
    })
  })

  describe('the schedule', () => {
    const runs = () =>
      db
        .select({ status: syncRuns.status })
        .from(syncRuns)
        .where(and(eq(syncRuns.organizationId, c.organizationId), eq(syncRuns.source, HOUSEKEEPING)))

    it('runs with no scheduled sync, once a day, and a restart neither repeats nor skips it', async () => {
      // Only this file's runs: the finished scheduled sync keeps the organization out of other files' walks.
      await db.delete(syncRuns).where(and(eq(syncRuns.organizationId, c.organizationId), eq(syncRuns.source, HOUSEKEEPING)))
      const start = new Date()
      expect(await housekeepIfDue(deps(), { organizationId: c.organizationId, now: start })).toBe('ran')
      expect(await housekeepIfDue(deps(), { organizationId: c.organizationId, now: new Date(start.getTime() + HOUR) })).toBe('not-due')
      // A restart: new dependencies, nothing in memory.
      expect(await housekeepIfDue(deps({ outbox: null }), { organizationId: c.organizationId, now: new Date(start.getTime() + 20 * HOUR) })).toBe('not-due')
      expect(await housekeepIfDue(deps(), { organizationId: c.organizationId, now: new Date(Date.now() + 25 * HOUR) })).toBe('ran')
      expect((await runs()).map((one) => one.status)).toEqual(['ok', 'ok'])
    })

    it('does not count a run a sync kept out, so the next check tries again', async () => {
      // Only this file's runs: the finished scheduled sync keeps the organization out of other files' walks.
      await db.delete(syncRuns).where(and(eq(syncRuns.organizationId, c.organizationId), eq(syncRuns.source, HOUSEKEEPING)))
      let inner: Promise<unknown> = Promise.resolve()
      await withOrganizationLock(sql, c.organizationId, async () => {
        inner = housekeepIfDue(deps(), { organizationId: c.organizationId })
        await expect(inner).rejects.toThrow(/sync was running/)
      })
      await inner.catch(() => undefined)
      expect(await housekeepIfDue(deps(), { organizationId: c.organizationId })).toBe('ran')
      expect((await runs()).map((one) => one.status).sort()).toEqual(['error', 'ok'])
    })
  })
})
