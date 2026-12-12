import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, assets } from '../db/schema.js'
import { assetOf } from '../test/assets.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { ConnectInputError } from '../services/errors.js'
import { autoLink, createApp, decideAssets, markSeen } from './store.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('Deciding several assets at once, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const run = randomUUID().slice(0, 8)
  const ids = { one: `ios-one-${run}`, two: `ios-two-${run}`, old: `ios-old-${run}`, matched: `ios-matched-${run}` }
  const bundleId = `dev.example.seen.${run}`
  let scope: Scope

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `decide-${run}`)
    const { organizationId } = scope
    await db.insert(assets).values([
      { organizationId, kind: 'ios_app', externalId: ids.one, name: `Test App One ${run}`, details: { title: `Test App One ${run}` } },
      { organizationId, kind: 'ios_app', externalId: ids.two, name: `Test App Two ${run}` },
      { organizationId, kind: 'ios_app', externalId: ids.old, name: `Old Test App ${run}` },
      { organizationId, kind: 'ios_app', externalId: ids.matched, name: `Matched App ${run}` },
      { organizationId, kind: 'ios_app', externalId: `ios-seen-${run}`, name: `Seen App ${run}`, details: { bundleId } },
      { organizationId, kind: 'android_app', externalId: bundleId, name: `Seen App ${run}` },
    ])
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  const appOf = async (externalId: string) => (await assetOf(db, 'ios_app', externalId)).appId

  it('adds new apps, links one to an existing app, and ignores the rest, in one go', async () => {
    const existing = await createApp(scope, `Matched App ${run}`)
    const [one, two, old, matched] = await Promise.all(Object.values(ids).map((id) => assetOf(db, 'ios_app', id)))

    const result = await decideAssets(scope, {
      assign: [
        { assetId: one!.id, appId: 'new' },
        { assetId: two!.id, appId: 'new' },
        { assetId: matched!.id, appId: existing },
      ],
      ignore: [old!.id],
    })
    expect(result.linked.map((asset) => asset.externalId).sort()).toEqual([ids.one, ids.two, ids.matched].sort())
    expect(result.ignored).toBe(1)

    expect(await appOf(ids.matched)).toBe(existing)
    const [made] = await db.select().from(apps).where(and(eq(apps.organizationId, scope.organizationId), eq(apps.name, `Test App One ${run}`)))
    expect(await appOf(ids.one)).toBe(made?.id)
    expect((await assetOf(db, 'ios_app', ids.old)).ignored).toBe(true)

    // Each new app has a colour of its own, also those made in one go.
    const colors = (await db.select({ color: apps.color }).from(apps).where(eq(apps.organizationId, scope.organizationId))).map((app) => app.color)
    expect(colors).toHaveLength(3)
    expect(colors).not.toContain(null)
    expect(new Set(colors).size).toBe(3)
  })

  it('changes nothing when one decision cannot be made', async () => {
    const before = await db.select({ id: apps.id }).from(apps).where(eq(apps.organizationId, scope.organizationId))
    const two = await assetOf(db, 'ios_app', ids.two)
    await expect(
      decideAssets(scope, {
        assign: [
          { assetId: two.id, appId: 'new' },
          // An app that does not exist.
          { assetId: two.id, appId: randomUUID() },
        ],
        ignore: [],
      }),
    ).rejects.toBeInstanceOf(ConnectInputError)
    const after = await db.select({ id: apps.id }).from(apps).where(eq(apps.organizationId, scope.organizationId))
    expect(after.length).toBe(before.length)
  })

  it('marks apps as seen without taking them out of automatic linking', async () => {
    const ios = await assetOf(db, 'ios_app', `ios-seen-${run}`)
    const android = await assetOf(db, 'android_app', bundleId)
    expect(await markSeen(scope, [ios.id, android.id])).toBe(2)
    expect((await assetOf(db, 'android_app', bundleId)).ignored).toBe(true)

    // Tracking the iOS app later still brings its Android twin along.
    await decideAssets(scope, { assign: [{ assetId: ios.id, appId: 'new' }], ignore: [] })
    await autoLink(scope)
    const iosApp = (await assetOf(db, 'ios_app', `ios-seen-${run}`)).appId
    expect(iosApp).not.toBeNull()
    expect((await assetOf(db, 'android_app', bundleId)).appId).toBe(iosApp)

    // A tracked app is not marked.
    expect(await markSeen(scope, [ios.id])).toBe(0)
  })
})
