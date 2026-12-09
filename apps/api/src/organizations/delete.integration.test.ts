import { randomUUID } from 'node:crypto'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { eq, inArray } from 'drizzle-orm'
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
  replyTemplates,
  reviewSettings,
  reviews,
  session,
  syncRuns,
  user,
  verification,
} from '../db/schema.js'
import { createSecrets } from '../lib/crypto.js'
import { withOrganizationLock } from '../sync/runner.js'
import { TOKEN, buildTestApp } from '../test/auth.js'
import { testDatabaseUrl } from '../test/database.js'
import { oneGoogleGrant } from '../test/google.js'
import { defaultScope, removeTestOrganization, testOrganization } from '../test/organizations.js'
import { ACCESS_HEADER, DASHBOARD_ACCESS } from '../trpc/init.js'
import { DASHBOARD_ORGANIZATION_REFUSAL, deleteOrganization } from './delete.js'
import type { Scope } from './scope.js'
import { TENANT_TABLES } from './tenancy.js'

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

/** Stands in for Google, TikTok and Meta, recording each revocation; `down` answers as if that host were down. */
function providers(down: string[] = []) {
  const revocations: string[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const target = new URL(String(input))
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (target.host === 'google.test' || target.pathname === '/v2/oauth/revoke/' || init?.method === 'DELETE') {
      revocations.push(target.host)
      if (down.includes(target.host)) return json({ error: 'server_error' }, 503)
      return target.host === 'graph.test' ? json({ success: true }) : json({})
    }
    return json({ error: { message: 'unknown', code: 803 } }, 404)
  }) as typeof fetch
  return { impl, revocations }
}

/**
 * Deleting an organization on the real tables: everything it holds goes, in every organization
 * table, and nothing of another organization; AppHQ's access is revoked first, best effort.
 * Names, addresses, slugs and tokens are invented.
 */
describe.skipIf(!url)('Deleting an organization, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const secrets = createSecrets('e'.repeat(64))
  const tag = randomUUID().slice(0, 8)
  const scopes: Scope[] = []

  async function organizationWith(slug: string): Promise<Scope> {
    const scope = await testOrganization(db, `${slug}-${tag}`)
    scopes.push(scope)
    return scope
  }

  /** One row of every kind in every organization table, and accounts of every kind that can be revoked. */
  async function fill(scope: Scope) {
    const { organizationId } = scope
    const [app] = await db.insert(apps).values({ organizationId, name: 'Invented app' }).returning({ id: apps.id })
    const later = new Date(Date.now() + 3_600_000)
    const rows = await db
      .insert(connections)
      .values([
        { organizationId, provider: 'youtube', externalAccountId: `UC-${tag}`, refreshTokenEnc: secrets.encrypt('yt-refresh') },
        { organizationId, provider: 'tiktok', externalAccountId: `tt-${tag}`, accessTokenEnc: secrets.encrypt('tt-access'), expiresAt: later },
        // Two Pages of one Facebook sign-in: one revocation is enough.
        { organizationId, provider: 'facebook', externalAccountId: `page-1-${tag}`, accessTokenEnc: secrets.encrypt('page-1'), details: { metaUserId: 'person-1' } },
        { organizationId, provider: 'facebook', externalAccountId: `page-2-${tag}`, accessTokenEnc: secrets.encrypt('page-2'), details: { metaUserId: 'person-1' } },
        { organizationId, provider: 'app_store', externalAccountId: `key-${tag}`, accessTokenEnc: secrets.encrypt('key') },
      ])
      .returning({ id: connections.id })
    await db.insert(assets).values({ organizationId, kind: 'tiktok_account', externalId: `tt-${tag}`, name: 'Invented account', appId: app!.id, connectionId: rows[1]!.id })
    await db.insert(metricDaily).values({ organizationId, appId: app!.id, connectionId: rows[1]!.id, date: '2026-11-01', source: 'tiktok', metric: 'views', value: 7 })
    const [post] = await db
      .insert(posts)
      .values({ organizationId, platform: 'tiktok', externalId: `post-${randomUUID()}`, appId: app!.id, connectionId: rows[1]!.id, publishedAt: new Date('2026-11-01T12:00:00Z') })
      .returning({ id: posts.id })
    await db.insert(postSnapshots).values({ organizationId, postId: post!.id, date: '2026-11-01', views: 5, likes: 1, comments: 0, shares: 0 })
    await db.insert(reviews).values({ organizationId, appId: app!.id, store: 'app_store', externalId: `review-${randomUUID()}`, rating: 4, body: 'Invented review', createdAt: new Date('2026-11-01T12:00:00Z') })
    await db.insert(reviewSettings).values({ organizationId, replyInstructions: 'Sign off as the test team.' })
    await db.insert(replyTemplates).values({ organizationId, name: 'Thanks', body: 'Invented reply' })
    await db.insert(syncRuns).values({ organizationId, source: 'tiktok', appId: app!.id, status: 'ok' })
  }

  /** How many rows the organization has in each organization table, read past row-level security. */
  async function counts(scope: Scope) {
    const found: Record<string, number> = {}
    for (const table of TENANT_TABLES) {
      const [row] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where organization_id = $1`, [scope.organizationId])
      found[table] = row?.n ?? 0
    }
    return found
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
  })

  afterAll(async () => {
    for (const scope of scopes) await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  it('deletes every row of the organization in every table, revoking first, and nothing of another', async () => {
    const doomed = await organizationWith('delete-doomed')
    const other = await organizationWith('delete-other')
    await fill(doomed)
    await fill(other)
    expect(Object.values(await counts(doomed)).every((n) => n > 0)).toBe(true)
    const otherBefore = await counts(other)

    const stand = providers()
    const result = await deleteOrganization({ db, sql, secrets, env, fetch: stand.impl }, doomed.organizationId)
    expect(result).toEqual({ unconfirmed: [] })
    // YouTube, TikTok, and one for the Facebook sign-in behind both Pages. Keys have nothing to revoke.
    expect(stand.revocations.sort()).toEqual(['google.test', 'graph.test', 'tiktok.test'])

    expect(Object.values(await counts(doomed)).every((n) => n === 0)).toBe(true)
    expect(await db.select().from(organization).where(eq(organization.id, doomed.organizationId))).toEqual([])
    expect(await counts(other)).toEqual(otherBefore)
  })

  it('a revocation that fails is reported and does not stop the deletion', async () => {
    const doomed = await organizationWith('delete-failing')
    await fill(doomed)
    const stand = providers(['tiktok.test'])
    const result = await deleteOrganization({ db, sql, secrets, env, fetch: stand.impl }, doomed.organizationId)
    expect(result).toEqual({ unconfirmed: ['tiktok'] })
    expect(stand.revocations).toContain('tiktok.test')
    expect(Object.values(await counts(doomed)).every((n) => n === 0)).toBe(true)
  })

  it('two YouTube channels of one Google grant both count as revoked', async () => {
    const doomed = await organizationWith('delete-one-grant')
    await db.insert(connections).values([
      { organizationId: doomed.organizationId, provider: 'youtube', externalAccountId: `UC-a-${tag}`, refreshTokenEnc: secrets.encrypt('grant-token-a') },
      { organizationId: doomed.organizationId, provider: 'youtube', externalAccountId: `UC-b-${tag}`, refreshTokenEnc: secrets.encrypt('grant-token-b') },
    ])
    const grant = oneGoogleGrant(['grant-token-a', 'grant-token-b'])
    const result = await deleteOrganization({ db, sql, secrets, env, fetch: grant.impl }, doomed.organizationId)
    expect(result).toEqual({ unconfirmed: [] })
    expect(grant.answers).toEqual([200, 400])
    expect((await counts(doomed)).connections).toBe(0)
  })

  it('never deletes the organization the dashboard password opens', async () => {
    const dashboard = await defaultScope(db)
    await expect(deleteOrganization({ db, sql, secrets, env }, dashboard.organizationId)).rejects.toThrow(DASHBOARD_ORGANIZATION_REFUSAL)
    expect(await db.select().from(organization).where(eq(organization.id, dashboard.organizationId))).toHaveLength(1)
  })

  it('waits for a running sync, and gives up with a message', async () => {
    const busy = await organizationWith('delete-busy')
    await fill(busy)
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let locked = () => {}
    const holding = new Promise<void>((resolve) => (locked = resolve))
    const sync = withOrganizationLock(sql, busy.organizationId, async () => {
      locked()
      await held
    })
    await holding
    await expect(deleteOrganization({ db, sql, secrets, env, fetch: providers().impl, lockWaitMs: 1_500 }, busy.organizationId)).rejects.toThrow(
      'A sync is running in this organization',
    )
    expect((await counts(busy)).apps).toBe(1)
    release()
    await sync
  })

  describe('through the API', () => {
    let built: Awaited<ReturnType<typeof buildTestApp>>
    let doomed: Scope
    let kept: Scope
    const email = (name: string) => `${name}-delete-${tag}@example.com`
    const people = ['owner', 'admin', 'member'].map(email)
    const cookies: Record<string, string> = {}
    const ids: Record<string, string> = {}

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
    const message = (res: { json(): unknown }) => (res.json() as { error: { message: string } }).error.message
    const nameOf = (scope: Scope) => `Test delete-api-${scope === doomed ? 'doomed' : 'kept'}-${tag}`

    beforeAll(async () => {
      built = await buildTestApp({
        db,
        sql,
        allowDashboardPassword: true,
        database: drizzleAdapter(db, { provider: 'pg', schema: { user, session, account, verification, organization, member, invitation } }),
      })
      doomed = await organizationWith('delete-api-doomed')
      kept = await organizationWith('delete-api-kept')
      await db.insert(apps).values({ organizationId: doomed.organizationId, name: 'Doomed app' })
      await db.insert(apps).values({ organizationId: kept.organizationId, name: 'Kept app' })
      for (const role of ['owner', 'admin', 'member'] as const) {
        const signedIn = await built.signIn({ email: email(role), emailVerified: true })
        await db.insert(member).values({ organizationId: doomed.organizationId, userId: signedIn.userId!, role })
        cookies[role] = signedIn.cookie
        ids[role] = signedIn.userId!
      }
      // The member also belongs to another organization, joined later.
      await db.insert(member).values({ organizationId: kept.organizationId, userId: ids.member!, role: 'member', createdAt: new Date(Date.now() + 1_000) })
      await db.insert(invitation).values({ organizationId: doomed.organizationId, email: email('invited'), role: 'member', inviterId: ids.owner!, expiresAt: new Date(Date.now() + 86_400_000) })
    })

    afterAll(async () => {
      await built?.app.close()
      await db.delete(user).where(inArray(user.email, people))
    })

    it('refuses a member and an admin', async () => {
      for (const role of ['member', 'admin']) {
        const res = await call('organization.delete', { cookie: cookies[role]! }, { name: nameOf(doomed) })
        expect(res.statusCode).toBe(403)
        expect(message(res)).toBe('Only an owner can delete the organization.')
      }
      expect(await db.select().from(organization).where(eq(organization.id, doomed.organizationId))).toHaveLength(1)
    })

    it('refuses the dashboard password', async () => {
      const res = await call('organization.delete', { [ACCESS_HEADER]: DASHBOARD_ACCESS }, { name: 'Default' })
      expect(res.statusCode).toBe(403)
      expect(message(res)).toBe('Sign in with your account to delete the organization.')
    })

    it('asks the owner to type the name exactly', async () => {
      const res = await call('organization.delete', { cookie: cookies.owner! }, { name: 'Something else' })
      expect(res.statusCode).toBe(400)
      expect(await db.select().from(organization).where(eq(organization.id, doomed.organizationId))).toHaveLength(1)
    })

    it('lets an owner delete it; other members lose it and keep their other organization', async () => {
      // The member is working in the doomed organization, their oldest.
      expect(data<{ name: string }>(await call('organization.current', { cookie: cookies.member! })).name).toBe(nameOf(doomed))

      const res = await call('organization.delete', { cookie: cookies.owner! }, { name: ` ${nameOf(doomed).toUpperCase()} ` })
      expect(res.statusCode).toBe(200)
      expect(data(res)).toEqual({ unconfirmed: [] })

      expect(await db.select().from(organization).where(eq(organization.id, doomed.organizationId))).toEqual([])
      expect(await db.select().from(member).where(eq(member.organizationId, doomed.organizationId))).toEqual([])
      expect(await db.select().from(invitation).where(eq(invitation.organizationId, doomed.organizationId))).toEqual([])
      expect(await db.select().from(apps).where(eq(apps.organizationId, doomed.organizationId))).toEqual([])
      // Sessions forget it; the accounts themselves stay.
      const theirs = await db.select({ active: session.activeOrganizationId }).from(session).where(inArray(session.userId, Object.values(ids)))
      expect(theirs.every((row) => row.active !== doomed.organizationId)).toBe(true)
      expect(await db.select().from(user).where(inArray(user.id, Object.values(ids)))).toHaveLength(3)

      // The member carries on in their other organization, and sees only it.
      expect(data<{ name: string }>(await call('organization.current', { cookie: cookies.member! })).name).toBe(nameOf(kept))
      expect(data<{ name: string }[]>(await call('apps.list', { cookie: cookies.member! })).map((row) => row.name)).toEqual(['Kept app'])
      // The owner and the admin belong nowhere now: the dashboard refuses them, as anyone without a membership.
      expect((await call('apps.list', { cookie: cookies.owner! })).statusCode).toBe(403)
      expect((await call('apps.list', { cookie: cookies.admin! })).statusCode).toBe(403)
      expect(await db.select().from(apps).where(eq(apps.organizationId, kept.organizationId))).toHaveLength(1)
    })
  })
})
