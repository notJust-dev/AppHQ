import { setTimeout as sleep } from 'node:timers/promises'
import { and, count, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm'
import { z } from 'zod'
import { metricDaily, reviews, type NewMetric } from '../../db/schema.js'
import { toAlpha2 } from '../../lib/countries.js'
import type { IsoDate } from '../../lib/dates.js'
import type { Scope } from '../../organizations/scope.js'

/**
 * Each tracked app's star rating and number of ratings in the App Store, once a day, per country.
 * App Store Connect's API has no such numbers; the public App Store listing does, one country
 * (storefront) at a time, with or without a written review. Kept as `rating_count` and
 * `rating_average` in metric_daily, the country in `dimension` (alpha-2), and the countries read
 * together under ''. The daily rise in the count is how many people rated that day, which the
 * review attack check reads.
 */

const LOOKUP_URL = process.env.ITUNES_LOOKUP_URL ?? 'https://itunes.apple.com/lookup'
const LOOKUP_BATCH = 100

/** The countries read each day: always the US, then the ones the app's reviews come from most. */
export const MAX_STOREFRONTS = 25

/** Apple's public lookup is rate limited (about twenty requests a minute), so requests are spaced. */
const SPACING_MS = process.env.VITEST ? 0 : 3_000

const lookupResults = z.object({
  results: z.array(
    z.object({ trackId: z.number(), averageUserRating: z.number().optional(), userRatingCount: z.number().optional() }),
  ),
})

export interface RatedApp {
  id: string
  iosAppId: string
}

/** The countries to read: the US, then the ones with the most reviews in the last year. */
export async function storefrontsFor(scope: Scope, appIds: string[], now: Date = new Date()): Promise<string[]> {
  if (appIds.length === 0) return []
  const since = new Date(now.getTime() - 365 * 86_400_000)
  const rows = await scope.run((db) =>
    db
      .select({ territory: reviews.territory, n: count() })
      .from(reviews)
      .where(
        and(
          eq(reviews.organizationId, scope.organizationId),
          eq(reviews.store, 'app_store'),
          inArray(reviews.appId, appIds),
          isNotNull(reviews.territory),
          gte(reviews.createdAt, since),
        ),
      )
      .groupBy(reviews.territory)
      .orderBy(desc(count())),
  )
  const countries = ['US', ...rows.map((row) => toAlpha2(row.territory)).filter((code): code is string => code !== null)]
  return [...new Set(countries)].slice(0, MAX_STOREFRONTS)
}

/** Whether today's numbers are already stored, so the listing is read once a day. */
export async function hasRatingsFor(scope: Scope, date: IsoDate): Promise<boolean> {
  const [row] = await scope.run((db) =>
    db
      .select({ id: metricDaily.id })
      .from(metricDaily)
      .where(
        and(
          eq(metricDaily.organizationId, scope.organizationId),
          eq(metricDaily.date, date),
          eq(metricDaily.source, 'app_store'),
          eq(metricDaily.metric, 'rating_count'),
        ),
      )
      .limit(1),
  )
  return row !== undefined
}

/**
 * Today's ratings of the apps, per country and over the countries read. A country that fails is
 * skipped: the numbers are a daily snapshot, and tomorrow's covers the gap.
 */
export async function readAppStoreRatings(options: {
  apps: RatedApp[]
  storefronts: string[]
  date: IsoDate
  connectionId: string | null
  fetch?: typeof fetch
  spacingMs?: number
}): Promise<NewMetric[]> {
  const doFetch = options.fetch ?? fetch
  const spacing = options.spacingMs ?? SPACING_MS
  const byApple = new Map(options.apps.map((app) => [app.iosAppId, app.id]))
  const rows: NewMetric[] = []
  const totals = new Map<string, { count: number; weighted: number }>()
  const row = (appId: string, metric: string, dimension: string, value: number): NewMetric => ({
    appId,
    connectionId: options.connectionId,
    date: options.date,
    source: 'app_store',
    metric,
    dimension,
    value,
  })

  let first = true
  for (const storefront of options.storefronts) {
    for (let i = 0; i < options.apps.length; i += LOOKUP_BATCH) {
      if (!first && spacing > 0) await sleep(spacing)
      first = false
      try {
        const ids = options.apps.slice(i, i + LOOKUP_BATCH).map((app) => app.iosAppId).join(',')
        const response = await doFetch(`${LOOKUP_URL}?id=${ids}&country=${storefront.toLowerCase()}`, { signal: AbortSignal.timeout(15_000) })
        if (!response.ok) continue
        const parsed = lookupResults.safeParse(await response.json())
        for (const result of parsed.data?.results ?? []) {
          const appId = byApple.get(String(result.trackId))
          if (!appId || result.userRatingCount === undefined) continue
          const ratings = result.userRatingCount
          const average = result.averageUserRating ?? 0
          rows.push(row(appId, 'rating_count', storefront, ratings))
          if (ratings > 0) rows.push(row(appId, 'rating_average', storefront, average))
          const total = totals.get(appId) ?? { count: 0, weighted: 0 }
          totals.set(appId, { count: total.count + ratings, weighted: total.weighted + average * ratings })
        }
      } catch {
        // Unreachable or unreadable: that country is missing today.
      }
    }
  }

  for (const [appId, total] of totals) {
    rows.push(row(appId, 'rating_count', '', total.count))
    if (total.count > 0) rows.push(row(appId, 'rating_average', '', Math.round((total.weighted / total.count) * 1000) / 1000))
  }
  return rows
}
