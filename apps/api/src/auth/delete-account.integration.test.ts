import { randomUUID } from 'node:crypto'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { and, eq, inArray, or } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { account, apps, connections, invitation, member, organization, session, user, verification, waitlist } from '../db/schema.js'
import { CONFIG, TOKEN, buildTestApp } from '../test/auth.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { codeIdentifier } from './email.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

/**
 * People deleting their own account, on the real tables, in each of the three cases: the only
 * owner of an organization with other members is refused; the only member of an organization
 * takes it with them; anyone else leaves theirs. Names, addresses and slugs are invented.
 */
describe.skipIf(!url)('Deleting your own account, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const tag = randomUUID().slice(0, 8)
  const email = (name: string) => `${name}-leaving-${tag}@example.com`
  const people = ['alone', 'sole-owner', 'colleague', 'leaver', 'waiting'].map(email)
  const cookies: Record<string, string> = {}
  const ids: Record<string, string> = {}
  let built: Awaited<ReturnType<typeof buildTestApp>>
  let solo: Scope
  let shared: Scope

  const call = (path: string, cookie: string, input?: unknown) =>
    input === undefined
      ? built.app.inject({ method: 'GET', url: `/trpc/${path}`, headers: { authorization: `Bearer ${TOKEN}`, cookie } })
      : built.app.inject({
          method: 'POST',
          url: `/trpc/${path}`,
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', cookie },
          payload: JSON.stringify(input),
        })
  const data = <T>(res: { json(): unknown }) => (res.json() as { result: { data: T } }).result.data
  const message = (res: { json(): unknown }) => (res.json() as { error: { message: string } }).error.message

  beforeAll(async () => {
    await runMigrations({ db, sql })
    built = await buildTestApp({
      db,
      sql,
      database: drizzleAdapter(db, { provider: 'pg', schema: { user, session, account, verification, organization, member, invitation } }),
    })
    solo = await testOrganization(db, `leaving-solo-${tag}`)
    shared = await testOrganization(db, `leaving-shared-${tag}`)
    for (const name of ['alone', 'sole-owner', 'colleague', 'leaver']) {
      const signedIn = await built.signIn({ email: email(name), emailVerified: true })
      cookies[name] = signedIn.cookie
      ids[name] = signedIn.userId!
    }
    await db.insert(member).values([
      { organizationId: solo.organizationId, userId: ids.alone!, role: 'owner' },
      { organizationId: shared.organizationId, userId: ids['sole-owner']!, role: 'owner' },
      { organizationId: shared.organizationId, userId: ids.colleague!, role: 'admin' },
      { organizationId: shared.organizationId, userId: ids.leaver!, role: 'member' },
    ])
  })

  afterAll(async () => {
    await built?.app.close()
    await db.delete(user).where(inArray(user.email, people))
    await db.delete(waitlist).where(inArray(waitlist.email, people))
    for (const scope of [solo, shared].filter(Boolean)) await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  it('refuses the only owner of an organization with other members, and deletes nothing', async () => {
    const plan = data<{ refused: string | null }>(await call('account.deletionPlan', cookies['sole-owner']!))
    expect(plan.refused).toMatch(/only owner of “Test leaving-shared-/)

    const res = await call('account.delete', cookies['sole-owner']!, { email: email('sole-owner') })
    expect(res.statusCode).toBe(400)
    expect(message(res)).toBe(plan.refused)
    expect(await db.select().from(user).where(eq(user.id, ids['sole-owner']!))).toHaveLength(1)
    expect(await db.select().from(member).where(eq(member.organizationId, shared.organizationId))).toHaveLength(3)
  })

  it('someone who only asked for access, with no organization, can delete their account', async () => {
    const waiting = await built.signIn({ email: email('waiting'), emailVerified: true })
    expect((await call('account.requestAccess', waiting.cookie, null)).statusCode).toBe(200)
    expect((await call('apps.list', waiting.cookie)).statusCode).toBe(403)
    expect(data(await call('account.deletionPlan', waiting.cookie))).toEqual({ deletes: [], leaves: [], refused: null })

    const res = await call('account.delete', waiting.cookie, { email: email('waiting') })
    expect(res.statusCode).toBe(200)
    expect(await db.select().from(user).where(eq(user.id, waiting.userId!))).toEqual([])
  })

  it('asks for the address typed exactly', async () => {
    const res = await call('account.delete', cookies.leaver!, { email: 'someone-else@example.com' })
    expect(res.statusCode).toBe(400)
    expect(await db.select().from(user).where(eq(user.id, ids.leaver!))).toHaveLength(1)
  })

  it('a member leaves: their membership goes, the organization and the others stay', async () => {
    expect(data(await call('account.deletionPlan', cookies.leaver!))).toEqual({ deletes: [], leaves: [`Test leaving-shared-${tag}`], refused: null })
    const res = await call('account.delete', cookies.leaver!, { email: email('leaver').toUpperCase() })
    expect(res.statusCode).toBe(200)
    expect(data(res)).toEqual({ unconfirmed: [], deletedOrganizations: [] })

    expect(await db.select().from(user).where(eq(user.id, ids.leaver!))).toEqual([])
    const left = await db.select({ userId: member.userId }).from(member).where(eq(member.organizationId, shared.organizationId))
    expect(left.map((row) => row.userId).sort()).toEqual([ids['sole-owner']!, ids.colleague!].sort())
    // Signed out everywhere: the session is gone.
    expect((await call('account.get', cookies.leaver!)).statusCode).toBe(401)
    expect((await call('apps.list', cookies.colleague!)).statusCode).toBe(200)
  })

  it('the only member takes the organization with them, and everything stored about them goes', async () => {
    await db.insert(apps).values({ organizationId: solo.organizationId, name: 'Solo app' })
    // Lost already, so nothing can be revoked: the result says so.
    await db.insert(connections).values({ organizationId: solo.organizationId, provider: 'youtube', externalAccountId: `UC-${tag}`, status: 'needs_reauth' })
    // An invitation to their address from another organization, a reset link, a sign-up code, and a waitlist entry.
    await db.insert(invitation).values({
      organizationId: shared.organizationId,
      email: email('alone'),
      role: 'member',
      inviterId: ids['sole-owner']!,
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    const identifier = codeIdentifier(CONFIG.secret, email('alone'))
    await db.insert(verification).values([
      { identifier: `reset-password:${randomUUID()}`, value: ids.alone!, expiresAt: new Date(Date.now() + 3_600_000) },
      { identifier, value: 'sealed:0', expiresAt: new Date(Date.now() + 600_000) },
    ])
    await db.insert(waitlist).values({ email: email('alone'), answers: { apps: '1' } })

    expect(data(await call('account.deletionPlan', cookies.alone!))).toEqual({ deletes: [`Test leaving-solo-${tag}`], leaves: [], refused: null })
    const res = await call('account.delete', cookies.alone!, { email: email('alone') })
    expect(res.statusCode).toBe(200)
    expect(data(res)).toEqual({ unconfirmed: ['youtube'], deletedOrganizations: [`Test leaving-solo-${tag}`] })

    expect(await db.select().from(organization).where(eq(organization.id, solo.organizationId))).toEqual([])
    expect(await db.select().from(apps).where(eq(apps.organizationId, solo.organizationId))).toEqual([])
    expect(await db.select().from(connections).where(eq(connections.organizationId, solo.organizationId))).toEqual([])
    expect(await db.select().from(user).where(eq(user.id, ids.alone!))).toEqual([])
    expect(await db.select().from(account).where(eq(account.userId, ids.alone!))).toEqual([])
    expect(await db.select().from(session).where(eq(session.userId, ids.alone!))).toEqual([])
    expect(await db.select().from(verification).where(or(eq(verification.value, ids.alone!), eq(verification.identifier, identifier)))).toEqual([])
    expect(await db.select().from(invitation).where(eq(invitation.email, email('alone')))).toEqual([])
    expect(await db.select().from(waitlist).where(eq(waitlist.email, email('alone')))).toEqual([])
    expect((await call('account.get', cookies.alone!)).statusCode).toBe(401)

    // The other organization and its people are untouched.
    const still = await db.select().from(member).where(and(eq(member.organizationId, shared.organizationId)))
    expect(still).toHaveLength(2)
  })
})
