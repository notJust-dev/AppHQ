import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { linkedAssets } from '../../assets/store.js'
import type { Scope } from '../../organizations/scope.js'
import { apps, connections, type NewMetric } from '../../db/schema.js'
import type { Secrets } from '../../lib/crypto.js'
import { eachDay, todayUtc } from '../../lib/dates.js'
import { mapLimit } from '../../lib/pool.js'
import { upsertMetrics } from '../../metrics/upsert.js'
import { withStatus } from '../access.js'
import type { AccountConnector } from '../types.js'
import { readAnalyticsState, syncStoreAnalytics, type AnalyticsState } from './analytics.js'
import { hasRatingsFor, readAppStoreRatings, storefrontsFor } from './ratings.js'
import { syncAppStoreReviews, type ReviewsState } from './reviews.js'
import { saveReviews } from '../../reviews/save.js'
import { AppStoreError, createAppStoreClient } from './client.js'
import { fetchAppIcons } from './icons.js'
import { saveAppStoreApps } from './link-apps.js'
import { developerOf, summarizeSalesReport } from './sales-report.js'
import type { AppStoreCredentials } from './token.js'

export const APP_STORE = 'app_store'

/** Apple keeps daily sales reports for a year. */
export const APP_STORE_HISTORY_DAYS = 364

const credentialsSchema = z.object({
  issuerId: z.string(),
  keyId: z.string(),
  privateKey: z.string(),
  vendorNumber: z.string(),
})

/** The organization's App Store Connect account: a connection that belongs to no particular app. */
export const findAppStoreConnection = (scope: Scope) =>
  scope
    .run((db) =>
      db
        .select()
        .from(connections)
        .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.provider, APP_STORE)))
        .limit(1),
    )
    .then((rows) => rows[0])

/**
 * The account's iOS apps that belong to an active app, the ones to sync. With `owned`, only
 * those still in the account: a report says nothing about any other app, so an app from
 * elsewhere (demo data, another account) must not be given zeros.
 */
export async function trackedIosApps(scope: Scope, connectionId: string, owned?: Set<string>) {
  const active = new Set(
    (
      await scope.run((db) =>
        db
          .select({ id: apps.id })
          .from(apps)
          .where(and(eq(apps.organizationId, scope.organizationId), eq(apps.isActive, true))),
      )
    ).map((app) => app.id),
  )
  return (await linkedAssets(scope, 'ios_app'))
    .map(({ asset }) => asset)
    .filter(
      (asset) =>
        asset.connectionId === connectionId &&
        (!owned || owned.has(asset.externalId)) &&
        asset.appId !== null &&
        active.has(asset.appId),
    )
    .map((asset) => ({ id: asset.appId ?? '', iosAppId: asset.externalId, name: asset.name }))
}

/**
 * How an App Store account is named where it is listed. Its stored name is the seller name, once
 * a sales report has given it; until then, its vendor number (the connection's external id).
 */
export const appStoreAccountName = (sellerName: string | null, vendorNumber: string | null) =>
  sellerName ?? (vendorNumber ? `Vendor ${vendorNumber}` : null)

export const readAppStoreCredentials = (secrets: Secrets, encrypted: string): AppStoreCredentials =>
  credentialsSchema.parse(JSON.parse(secrets.decrypt(encrypted)))

/**
 * The account's apps and their icons, then downloads, re-downloads and updates per app and day,
 * from Apple's daily Summary Sales Report (one request per day covers every app in the account),
 * then store page views and impressions from each tracked app's analytics reports, then its
 * customer reviews.
 */
export function createAppStoreConnector(options: { fetch?: typeof fetch } = {}): AccountConnector {
  return {
    source: APP_STORE,
    scope: 'account',

    async isConfigured(scope) {
      return (await findAppStoreConnection(scope)) !== undefined
    },

    async sync(scope) {
      const { organizationId, range, secrets } = scope
      const connection = await findAppStoreConnection(scope)
      if (!connection?.accessTokenEnc) throw new Error('No App Store Connect key is stored')
      const credentials = readAppStoreCredentials(secrets, connection.accessTokenEnc)
      const client = createAppStoreClient({ credentials, fetch: options.fetch })
      // The seller name, from the first report that has rows: the account's name.
      let developer: string | null = null

      const rows: NewMetric[] = []
      const failures: string[] = []
      let keyRejected = false
      let analyticsState: AnalyticsState | undefined
      let reviewsState: ReviewsState | undefined
      let reviewsSaved = 0

      try {
        // Picks up apps published since the last run, and icons changed by a new build.
        const storeApps = await client.listApps()
        const icons = await fetchAppIcons({
          client,
          appleIds: storeApps.map((app) => app.appleId),
          fetch: options.fetch,
        })
        await saveAppStoreApps(scope, connection.id, storeApps, icons)

        const tracked = await trackedIosApps(scope, connection.id, new Set(storeApps.map((app) => app.appleId)))

        await mapLimit(eachDay(range), 4, async (date) => {
          if (keyRejected) return
          try {
            const report = await client.getDailySalesReport(date)
            // No report: the day is not ready yet (today, usually yesterday too) or had no activity.
            if (report === null) return
            developer ??= developerOf(report)
            const totals = summarizeSalesReport(report)
            for (const app of tracked) {
              // A report that exists is complete, so an app missing from it had zero that day.
              const total = totals.get(app.iosAppId ?? '')
              const metric = (name: string, value: number) =>
                rows.push({ appId: app.id, date, source: APP_STORE, metric: name, value })
              metric('downloads', total?.downloads ?? 0)
              metric('redownloads', total?.redownloads ?? 0)
              metric('updates', total?.updates ?? 0)
            }
          } catch (err) {
            if (err instanceof AppStoreError && err.isAuthProblem) keyRejected = true
            failures.push(`${date}: ${err instanceof Error ? err.message : String(err)}`)
          }
        })

        if (!keyRejected) {
          const analytics = await syncStoreAnalytics({
            client,
            tracked,
            range,
            state: readAnalyticsState(connection.details),
            today: todayUtc(),
          })
          rows.push(...analytics.rows)
          failures.push(...analytics.failures)
          analyticsState = analytics.state

          const fetched = await syncAppStoreReviews({ client, tracked, range })
          reviewsSaved = await saveReviews(scope, fetched.readings)
          failures.push(...fetched.failures)
          reviewsState = fetched.state
        }

        // Star ratings per country, once a day, from the public App Store listing: no key needed.
        const today = todayUtc()
        if (tracked.length > 0 && !(await hasRatingsFor(scope, today))) {
          const storefronts = await storefrontsFor(scope, tracked.map((app) => app.id))
          rows.push(
            ...(await readAppStoreRatings({ apps: tracked, storefronts, date: today, connectionId: connection.id, fetch: options.fetch })),
          )
        }
      } catch (err) {
        if (err instanceof AppStoreError && err.isAuthProblem) keyRejected = true
        failures.push(err instanceof Error ? err.message : String(err))
      }

      const rowsWritten = await upsertMetrics(scope, rows)
      await scope.run((db) =>
        db
          .update(connections)
          .set({
            ...withStatus(keyRejected ? 'needs_reauth' : failures.length > 0 ? 'error' : 'ok', new Date()),
            lastSyncedAt: new Date(),
            ...(developer ? { displayName: developer } : {}),
            ...(analyticsState || reviewsState
              ? {
                  details: {
                    ...((connection.details as Record<string, unknown> | null) ?? {}),
                    ...(analyticsState ? { analytics: analyticsState } : {}),
                    ...(reviewsState ? { reviews: reviewsState } : {}),
                  },
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(connections.organizationId, organizationId), eq(connections.id, connection.id))),
      )

      if (failures.length > 0) {
        const shown = failures.slice(0, 3).join('; ')
        const more = failures.length > 3 ? ` (and ${failures.length - 3} more)` : ''
        throw new Error(`${failures.length} request(s) failed. ${shown}${more}`)
      }
      return { rowsWritten: rowsWritten + reviewsSaved }
    },
  }
}
