import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createAppStoreConnector,
  findAppStoreConnection,
  readAppStoreCredentials,
} from '../connectors/app-store/connector.js'
import { salesReport } from '../connectors/app-store/fixtures.js'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, assets, connections, metricDaily, reviews } from '../db/schema.js'
import { assignAsset } from '../assets/store.js'
import { listAccounts } from '../queries/list-accounts.js'
import { listApps } from '../queries/list-apps.js'
import { assetOf } from '../test/assets.js'
import { createSecrets } from '../lib/crypto.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { ConnectInputError, connectAppStore } from './connect-app-store.js'
import { startAppStoreReports } from './start-app-store-reports.js'
import { readAnalyticsState } from '../connectors/app-store/analytics.js'
import { connectRevenueCat } from './connect-revenuecat.js'

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('App Store Connect, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  let scope: Scope
  const secrets = createSecrets('d'.repeat(64))
  const log = { info() {}, warn() {}, error() {} }

  const run = randomUUID().slice(0, 8)
  const first = { id: `9${Date.now()}1`, name: `Store App One ${run}`, bundleId: `dev.example.one.${run}` }
  const second = { id: `9${Date.now()}2`, name: `Store App Two ${run}`, bundleId: `dev.example.two.${run}` }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const input = {
    issuerId: 'issuer-integration',
    keyId: 'KEYINTEG',
    vendorNumber: '85999001',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }

  const reports: Record<string, string> = {
    '2026-11-17': salesReport([
      { appleId: first.id, productType: '1F', units: 12, developer: 'Example Studio Ltd' },
      { appleId: first.id, productType: '7F', units: 30 },
      { appleId: second.id, productType: '1', units: 4 },
    ]),
    // The second app had no activity on this day and is absent from the report.
    '2026-11-18': salesReport([{ appleId: first.id, productType: '1F', units: 9 }]),
  }

  /** Report requests made so far, by app, while a test wants Apple to remember them. */
  let requested: Map<string, { id: string; accessType: string }[]> | null = null

  /** Stands in for App Store Connect. */
  const appStore = (options: { admin?: boolean; reject?: boolean } = {}) =>
    (async (target: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { pathname, searchParams } = new URL(String(target))
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
      const refuse = (status: number) => json({ errors: [{ code: 'DENIED', detail: 'denied' }] }, status)

      if (options.reject) return refuse(401)
      if (pathname === '/v1/apps') {
        return json({
          data: [first, second].map((app) => ({
            id: app.id,
            attributes: { name: app.name, bundleId: app.bundleId },
          })),
        })
      }
      if (pathname === '/v1/salesReports') {
        const report = reports[searchParams.get('filter[reportDate]') ?? '']
        return report ? new Response(gzipSync(report)) : refuse(404)
      }
      if (pathname === '/v1/builds') {
        // A key with fewer rights may not read builds.
        if (options.admin === false) return refuse(403)
        if (searchParams.get('filter[app]') !== first.id) return json({ data: [] })
        return json({
          data: [{ attributes: { iconAssetToken: { templateUrl: `https://is1-ssl.mzstatic.com/${run}/one/{w}x{h}bb.{f}` } } }],
        })
      }
      if (pathname === '/lookup') {
        // The public App Store listing, which knows the second app.
        return json({
          results: [{ trackId: Number(second.id), artworkUrl512: `https://is1-ssl.mzstatic.com/${run}/two/512x512bb.jpg` }],
        })
      }
      if (pathname.endsWith('/analyticsReportRequests')) {
        if (init?.method === 'POST') {
          if (options.admin === false) return refuse(403)
          const body = JSON.parse(String(init.body)) as {
            data: { attributes: { accessType: string }; relationships: { app: { data: { id: string } } } }
          }
          const appleId = body.data.relationships.app.data.id
          const list = requested?.get(appleId) ?? []
          list.push({ id: `request-${appleId}-${list.length}`, accessType: body.data.attributes.accessType })
          requested?.set(appleId, list)
          return json({}, 201)
        }
        const appleId = pathname.split('/')[3] ?? ''
        return json({
          data: (requested?.get(appleId) ?? []).map((request) => ({ id: request.id, attributes: { accessType: request.accessType } })),
        })
      }
      if (pathname.endsWith('/customerReviews')) {
        // Reading reviews needs the Admin, App Manager or Customer Support role.
        if (options.admin === false) return refuse(403)
        if (!pathname.includes(first.id)) return json({ data: [] })
        return json({
          data: [
            {
              id: `review-${run}`,
              attributes: {
                rating: 2,
                title: 'Crashes on launch',
                body: 'Since the update it closes right away.',
                reviewerNickname: 'sam',
                createdDate: '2026-11-17T09:30:00-08:00',
                territory: 'USA',
              },
              relationships: { response: { data: { type: 'customerReviewResponses', id: `reply-${run}` } } },
            },
            // Before the range: not read.
            {
              id: `old-review-${run}`,
              attributes: { rating: 5, title: 'Love it', body: 'Great', createdDate: '2026-10-01T10:00:00Z' },
            },
          ],
          included: [
            {
              type: 'customerReviewResponses',
              id: `reply-${run}`,
              attributes: { responseBody: 'Fixed in 1.2, thanks.', lastModifiedDate: '2026-11-18T10:00:00Z' },
            },
          ],
        })
      }
      return refuse(404)
    }) as typeof fetch

  /** The apps the two iOS apps of the account belong to, with each one's bundle id. */
  const ourApps = async () => {
    const linked = await db
      .select()
      .from(assets)
      .where(and(eq(assets.organizationId, scope.organizationId), eq(assets.kind, 'ios_app'), inArray(assets.externalId, [first.id, second.id])))
    const ids = linked.flatMap((asset) => (asset.appId ? [asset.appId] : []))
    if (ids.length === 0) return []
    const rows = await db.select().from(apps).where(and(eq(apps.organizationId, scope.organizationId), inArray(apps.id, ids))).orderBy(apps.name)
    return rows.map((app) => ({
      ...app,
      bundleId: (linked.find((asset) => asset.appId === app.id)?.details as { bundleId?: string } | null)?.bundleId,
    }))
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `app-store-${randomUUID().slice(0, 8)}`)
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await sql.end({ timeout: 5 })
  })

  it('rejects a private key that is not one, before contacting Apple', async () => {
    await expect(
      connectAppStore({ ...scope, secrets, fetch: appStore() }, { ...input, privateKey: 'nonsense' }),
    ).rejects.toBeInstanceOf(ConnectInputError)
  })

  it("finds the account's apps without adding any, and stores the key encrypted", async () => {
    const result = await connectAppStore({ ...scope, secrets, fetch: appStore() }, input)

    expect(result).toEqual({ apps: 2, linked: 0, reviews: true })
    // They wait on the Apps page until the person adds the ones to track.
    expect(await ourApps()).toEqual([])
    expect(await assetOf(db, 'ios_app', first.id)).toMatchObject({ appId: null, details: { bundleId: first.bundleId } })

    // No sales that day, so no seller name yet: the account is listed by its vendor number.
    const connection = await findAppStoreConnection(scope)
    expect(connection).toMatchObject({ displayName: null, externalAccountId: '85999001' })
    const listed = (await listAccounts.handler(scope)).find((family) => family.family === 'app_store')?.accounts[0]
    expect(listed?.displayName).toBe('Vendor 85999001')
    expect(connection?.accessTokenEnc).not.toContain('PRIVATE KEY')
    expect(readAppStoreCredentials(secrets, connection?.accessTokenEnc ?? '')).toMatchObject({
      issuerId: 'issuer-integration',
      vendorNumber: '85999001',
    })
  })

  it('adds the apps the person picks', async () => {
    for (const app of [first, second]) {
      await assignAsset(scope, { assetId: (await assetOf(db, 'ios_app', app.id)).id, appId: 'new' })
    }
    expect((await ourApps()).map((app) => app.bundleId)).toEqual([first.bundleId, second.bundleId])
  })

  it('still syncs with a key that may not ask for analytics reports, and notes it', async () => {
    expect((await connectAppStore({ ...scope, secrets, fetch: appStore({ admin: false }) }, input)).linked).toBe(2)

    const connector = createAppStoreConnector({ fetch: appStore({ admin: false }) })
    await connector.sync({ ...scope, apps: [], range: { from: '2026-11-17', to: '2026-11-18' }, log, secrets })

    const connection = await findAppStoreConnection(scope)
    expect(connection?.status).toBe('ok')
    expect(connection?.details).toMatchObject({ analytics: { needsAdmin: true }, reviews: { access: 'forbidden' } })
  })

  it('says at connect when the key may not read reviews', async () => {
    expect((await connectAppStore({ ...scope, secrets, fetch: appStore({ admin: false }) }, input)).reviews).toBe(false)
    expect((await findAppStoreConnection(scope))?.details).toMatchObject({ reviews: { access: 'forbidden' } })
  })

  it('starts the missing reports with an Admin key used once, and keeps only the request ids', async () => {
    const connector = createAppStoreConnector({ fetch: appStore({ admin: false }) })
    await connector.sync({ ...scope, apps: [], range: { from: '2026-11-17', to: '2026-11-18' }, log, secrets })
    expect(readAnalyticsState((await findAppStoreConnection(scope))?.details).missing.sort()).toEqual([first.id, second.id].sort())

    const { privateKey: adminKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const admin = { keyId: 'ADMINKEY', privateKey: adminKey.export({ type: 'pkcs8', format: 'pem' }).toString() }

    // A key that is not an Admin key is refused, and nothing changes.
    await expect(startAppStoreReports({ ...scope, secrets, fetch: appStore({ admin: false }) }, admin)).rejects.toThrow(ConnectInputError)

    requested = new Map()
    try {
      expect(await startAppStoreReports({ ...scope, secrets, fetch: appStore() }, admin)).toEqual({ apps: 2, started: 4 })
      const connection = await findAppStoreConnection(scope)
      const state = readAnalyticsState(connection?.details)
      expect(state).toMatchObject({ needsAdmin: false, missing: [] })
      expect(state.requests[first.id]).toEqual({ ongoing: `request-${first.id}-0`, snapshot: `request-${first.id}-1` })
      // The stored key is still the connected one: the Admin key is not kept.
      expect(readAppStoreCredentials(secrets, connection?.accessTokenEnc ?? '').keyId).toBe(input.keyId)
      expect(JSON.stringify(connection)).not.toContain('ADMINKEY')
      // Asked again, nothing new is started.
      expect(await startAppStoreReports({ ...scope, secrets, fetch: appStore() }, admin)).toEqual({ apps: 2, started: 0 })
    } finally {
      requested = null
      // Later tests start from no known requests.
      await connectAppStore({ ...scope, secrets, fetch: appStore() }, input)
    }
  })

  it('writes downloads per app and day, with zero for an app missing from a report', async () => {
    const connector = createAppStoreConnector({ fetch: appStore() })
    const range = { from: '2026-11-16', to: '2026-11-19' }

    await connector.sync({ ...scope, apps: [], range, log, secrets })
    // Running it again must not duplicate anything.
    await connector.sync({ ...scope, apps: [], range, log, secrets })

    const [one, two] = await ourApps()
    const downloads = (appId: string) =>
      db
        .select({ date: metricDaily.date, value: metricDaily.value })
        .from(metricDaily)
        .where(and(eq(metricDaily.appId, appId), eq(metricDaily.metric, 'downloads')))
        .orderBy(metricDaily.date)

    // Nothing is written for the 16th and 19th, which had no report at all.
    expect(await downloads(one?.id ?? '')).toEqual([
      { date: '2026-11-17', value: 12 },
      { date: '2026-11-18', value: 9 },
    ])
    expect(await downloads(two?.id ?? '')).toEqual([
      { date: '2026-11-17', value: 4 },
      { date: '2026-11-18', value: 0 },
    ])
    expect((await findAppStoreConnection(scope))?.status).toBe('ok')

    // The review written in the range, with its reply; the older one is left out.
    const saved = await db.select().from(reviews).where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.appId, one?.id ?? '')))
    expect(saved).toMatchObject([
      {
        store: 'app_store',
        externalId: `review-${run}`,
        rating: 2,
        author: 'sam',
        territory: 'USA',
        reply: 'Fixed in 1.2, thanks.',
      },
    ])
    expect((await findAppStoreConnection(scope))?.details).toMatchObject({ reviews: { access: 'ok' } })

    // The seller name came with the report, and connecting again on a day without sales keeps it.
    expect((await findAppStoreConnection(scope))?.displayName).toBe('Example Studio Ltd')
    await connectAppStore({ ...scope, secrets, fetch: appStore() }, input)
    expect((await findAppStoreConnection(scope))?.displayName).toBe('Example Studio Ltd')
  })

  it("shows each app's icon from its newest build, else from its store listing, and keeps it", async () => {
    const iconOf = async (appId: string | undefined) =>
      (await listApps.handler(scope, undefined)).find((app) => app.id === appId)?.iconUrl
    const [one, two] = await ourApps()
    const firstIcon = `https://is1-ssl.mzstatic.com/${run}/one/256x256bb.png`

    // Saved by the sync of the test before.
    expect(await iconOf(one?.id)).toBe(firstIcon)
    expect(await iconOf(two?.id)).toBe(`https://is1-ssl.mzstatic.com/${run}/two/256x256bb.jpg`)

    // A key that may not read builds: the first app's icon is not in its listing, yet it stays.
    const limited = createAppStoreConnector({ fetch: appStore({ admin: false }) })
    await limited.sync({ ...scope, apps: [], range: { from: '2026-11-17', to: '2026-11-18' }, log, secrets })
    expect(await iconOf(one?.id)).toBe(firstIcon)
    expect((await findAppStoreConnection(scope))?.status).toBe('ok')
  })

  it('leaves an app from outside the account alone', async () => {
    const outsider = { id: randomUUID(), name: 'Outsider' }
    const { organizationId } = scope
    await db.insert(apps).values({ organizationId, ...outsider })
    await db
      .insert(assets)
      .values({ organizationId, kind: 'ios_app', externalId: `not-in-account-${run}`, name: 'Outsider', appId: outsider.id })
    try {
      await db.insert(metricDaily).values({
        organizationId,
        appId: outsider.id,
        date: '2026-11-17',
        source: 'app_store',
        metric: 'downloads',
        value: 55,
      })

      const connector = createAppStoreConnector({ fetch: appStore() })
      await connector.sync({ ...scope, apps: [], range: { from: '2026-11-17', to: '2026-11-18' }, log, secrets })

      const rows = await db
        .select({ date: metricDaily.date, value: metricDaily.value })
        .from(metricDaily)
        .where(and(eq(metricDaily.organizationId, scope.organizationId), eq(metricDaily.appId, outsider.id)))
      expect(rows).toEqual([{ date: '2026-11-17', value: 55 }])
    } finally {
      await db.delete(assets).where(and(eq(assets.organizationId, scope.organizationId), eq(assets.externalId, `not-in-account-${run}`)))
      await db.delete(apps).where(and(eq(apps.organizationId, scope.organizationId), eq(apps.id, outsider.id)))
    }
  })

  it('reuses a store app when its RevenueCat project is connected afterwards', async () => {
    const projectId = `proj_${run}`
    const revenueCat = (async (target: Parameters<typeof fetch>[0]) => {
      const { pathname } = new URL(String(target))
      const body = pathname.endsWith('/apps')
        ? { items: [{ id: 'a1', type: 'app_store', app_store: { bundle_id: first.bundleId } }] }
        : { items: [{ id: projectId, name: 'A Different Name In RevenueCat' }] }
      return new Response(JSON.stringify(body))
    }) as typeof fetch

    const [connected] = await connectRevenueCat({ ...scope, secrets, fetch: revenueCat }, 'sk_live_key')

    const [one] = await ourApps()
    expect(connected).toEqual({
      name: 'A Different Name In RevenueCat',
      appId: one?.id,
      appName: one?.name,
      movedFrom: null,
      replaced: null,
    })
    expect((await assetOf(db, 'revenuecat_project', projectId)).appId).toBe(one?.id)
    expect(await ourApps()).toHaveLength(2)
  })

  it('marks the account for a new key when Apple rejects it', async () => {
    const connector = createAppStoreConnector({ fetch: appStore({ reject: true }) })

    await expect(
      connector.sync({ ...scope, apps: [], range: { from: '2026-11-17', to: '2026-11-18' }, log, secrets }),
    ).rejects.toThrow(/failed/)

    expect((await findAppStoreConnection(scope))?.status).toBe('needs_reauth')
  })

  it('connects the same App Store account in another organization without replacing this one', async () => {
    const other = await testOrganization(db, `app-store-other-${randomUUID().slice(0, 8)}`)
    const own = await findAppStoreConnection(scope)
    expect(own).toBeDefined()
    try {
      await connectAppStore({ ...other, secrets, fetch: appStore() }, input)
      // One account per organization: a different vendor there replaces only that organization's.
      await connectAppStore({ ...other, secrets, fetch: appStore() }, { ...input, vendorNumber: '85999002' })
      const theirs = await db.select().from(connections).where(and(eq(connections.organizationId, other.organizationId), eq(connections.provider, 'app_store')))
      expect(theirs.map((row) => row.externalAccountId)).toEqual(['85999002'])
      expect(await findAppStoreConnection(scope)).toEqual(own)
      const theirAssets = await db.select().from(assets).where(and(eq(assets.organizationId, other.organizationId), inArray(assets.externalId, [first.id, second.id])))
      expect(theirAssets).toHaveLength(2)
      expect(theirAssets.every((asset) => asset.connectionId === theirs[0]!.id)).toBe(true)
    } finally {
      await removeTestOrganization(db, other)
    }
  })
})
