import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { apps, metricDaily, reviews } from '../db/schema.js'
import { toAlpha2 } from '../lib/countries.js'
import { addDays, eachDay, previousPeriod, todayUtc, type IsoDate } from '../lib/dates.js'
import { BASELINE_DAYS, WINDOW_DAYS, detectAttack, type DetectReview } from '../reviews/detect.js'
import { primaryLanguage } from '../reviews/translate.js'
import { defineQuery } from './define.js'
import { checkRange, rangeFields } from './range.js'
import { LOW_RATING, REVIEW_STORES, reviewFilters } from './reviews.js'

type Store = (typeof REVIEW_STORES)[number]

/** A day as the database sees it, in UTC. */
const dayOf = sql<string>`to_char(${reviews.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`

/** Days before a range whose App Store rating counts are read, to count its first days' new ratings. */
const NEW_RATINGS_LOOKBACK = 7

/** The most countries or languages a breakdown lists; the rest are summed as "other". */
const MAX_ORIGINS = 15

export const getReviewTrends = defineQuery({
  name: 'get_review_trends',
  description:
    'Written reviews over time, for one app or store or all: per day and store, how many arrived ' +
    'and the sum of their stars (divide for the average), and per day how many gave each number of ' +
    'stars; where they came from, App Store countries and Google Play languages apart, with counts ' +
    'and averages against the period before; and the store rating itself per day (all ratings, ' +
    'with or without text), as the stores report it: App Store average, count and new ratings, ' +
    'Google Play average.',
  input: z
    .object({ appId: reviewFilters.appId, store: reviewFilters.store, ...rangeFields })
    .superRefine(checkRange),
  async handler(scope, input) {
    return scope.run(async (db) => {
      const { organizationId } = scope
      const days = eachDay(input)
      const previous = previousPeriod(input)
      const where = (from: IsoDate, to: IsoDate) =>
        and(
          eq(reviews.organizationId, organizationId),
          input.appId ? eq(reviews.appId, input.appId) : undefined,
          input.store ? eq(reviews.store, input.store) : undefined,
          gte(reviews.createdAt, new Date(`${from}T00:00:00.000Z`)),
          lte(reviews.createdAt, new Date(`${to}T23:59:59.999Z`)),
        )

      const [daily, origins, previousOrigins, snapshots] = await Promise.all([
        db
          .select({ date: dayOf, store: reviews.store, rating: reviews.rating, count: sql<number>`count(*)::int` })
          .from(reviews)
          .where(where(input.from, input.to))
          .groupBy(dayOf, reviews.store, reviews.rating),
        db
          .select({
            store: reviews.store,
            territory: reviews.territory,
            language: reviews.language,
            count: sql<number>`count(*)::int`,
            ratingSum: sql<number>`sum(${reviews.rating})::int`,
          })
          .from(reviews)
          .where(where(input.from, input.to))
          .groupBy(reviews.store, reviews.territory, reviews.language),
        db
          .select({
            store: reviews.store,
            territory: reviews.territory,
            language: reviews.language,
            count: sql<number>`count(*)::int`,
            ratingSum: sql<number>`sum(${reviews.rating})::int`,
          })
          .from(reviews)
          .where(where(previous.from, previous.to))
          .groupBy(reviews.store, reviews.territory, reviews.language),
        db
          .select({
            appId: metricDaily.appId,
            date: metricDaily.date,
            source: metricDaily.source,
            metric: metricDaily.metric,
            dimension: metricDaily.dimension,
            value: sql<number>`max(${metricDaily.value})`,
          })
          .from(metricDaily)
          .where(
            and(
              eq(metricDaily.organizationId, organizationId),
              input.appId ? eq(metricDaily.appId, input.appId) : undefined,
              inArray(metricDaily.source, input.store ? [input.store] : [...REVIEW_STORES]),
              inArray(metricDaily.metric, ['rating_average', 'rating_count']),
              // A week before the range too, so its first days have a reading to count new
              // ratings from; those days are not shown.
              gte(metricDaily.date, addDays(input.from, -NEW_RATINGS_LOOKBACK)),
              lte(metricDaily.date, input.to),
            ),
          )
          .groupBy(metricDaily.appId, metricDaily.date, metricDaily.source, metricDaily.metric, metricDaily.dimension),
      ])

      // Reviews per day and store, and per day by stars.
      const index = new Map(days.map((date, i) => [date, i]))
      const series = () => ({ count: days.map(() => 0), ratingSum: days.map(() => 0) })
      const stores: Record<Store, ReturnType<typeof series>> = { app_store: series(), google_play: series() }
      const byStars: Record<'1' | '2' | '3' | '4' | '5', number[]> = { 1: days.map(() => 0), 2: days.map(() => 0), 3: days.map(() => 0), 4: days.map(() => 0), 5: days.map(() => 0) }
      for (const row of daily) {
        const i = index.get(row.date)
        const store = stores[row.store as Store]
        if (i === undefined || !store) continue
        store.count[i]! += row.count
        store.ratingSum[i]! += row.count * row.rating
        const stars = byStars[String(row.rating) as keyof typeof byStars]
        if (stars) stars[i]! += row.count
      }

      // Where they came from: a country for the App Store, a language for Google Play.
      const originKey = (row: { store: string; territory: string | null; language: string | null }) => {
        if (row.store === 'app_store') {
          const country = toAlpha2(row.territory)
          return country ? `country:${country}` : 'unknown-country'
        }
        return row.language ? `language:${primaryLanguage(row.language)}` : 'unknown-language'
      }
      const fold = (rows: typeof origins) => {
        const map = new Map<string, { count: number; ratingSum: number }>()
        for (const row of rows) {
          const key = originKey(row)
          const entry = map.get(key) ?? { count: 0, ratingSum: 0 }
          entry.count += row.count
          entry.ratingSum += row.ratingSum
          map.set(key, entry)
        }
        return map
      }
      const now = fold(origins)
      const before = fold(previousOrigins)
      const average = (entry: { count: number; ratingSum: number } | undefined) =>
        entry && entry.count > 0 ? Math.round((entry.ratingSum / entry.count) * 100) / 100 : null
      type Origin = {
        /** A country or language, one not known, or the rest summed. */
        kind: 'country' | 'language' | 'unknown' | 'other'
        code: string | null
        count: number
        average: number | null
        previousCount: number
        previousAverage: number | null
      }
      // App Store countries and Google Play languages, each its own list: the most reviews first,
      // and past MAX_ORIGINS the rest summed.
      const listOf = (prefix: 'country' | 'language', unknown: string) => {
        const ranked = [...now.entries()].filter(([key]) => key.startsWith(`${prefix}:`) || key === unknown).sort((a, b) => b[1].count - a[1].count)
        const list: Origin[] = ranked.slice(0, MAX_ORIGINS).map(([key, entry]) => ({
          kind: key === unknown ? 'unknown' : prefix,
          code: key === unknown ? null : key.slice(prefix.length + 1),
          count: entry.count,
          average: average(entry),
          previousCount: before.get(key)?.count ?? 0,
          previousAverage: average(before.get(key)),
        }))
        const rest = ranked.slice(MAX_ORIGINS)
        if (rest.length > 0) {
          const other = rest.reduce((sum, [, entry]) => ({ count: sum.count + entry.count, ratingSum: sum.ratingSum + entry.ratingSum }), { count: 0, ratingSum: 0 })
          list.push({ kind: 'other', code: null, count: other.count, average: average(other), previousCount: 0, previousAverage: null })
        }
        return list
      }

      // The stores' own rating per day. Several apps together: the App Store's averages weighted
      // by their counts; Google Play gives no count, so its averages count alike.
      const nulls = () => days.map(() => null as number | null)
      const storeRating = {
        app_store: { average: nulls(), count: nulls() },
        google_play: { average: nulls() },
      }
      const totals = new Map<string, { weighted: number; count: number; sum: number; n: number }>()
      const counts = new Map<string, number>()
      for (const row of snapshots) {
        if (row.dimension !== '' || row.metric !== 'rating_count' || row.source !== 'app_store') continue
        counts.set(`${row.appId}|${row.date}`, row.value)
      }
      for (const row of snapshots) {
        if (row.dimension !== '') continue
        const key = `${row.source}|${row.date}`
        const entry = totals.get(key) ?? { weighted: 0, count: 0, sum: 0, n: 0 }
        if (row.metric === 'rating_count') entry.count += row.value
        if (row.metric === 'rating_average') {
          entry.sum += row.value
          entry.n += 1
          entry.weighted += row.value * (counts.get(`${row.appId}|${row.date}`) ?? 0)
        }
        totals.set(key, entry)
      }
      for (const [key, entry] of totals) {
        const [source, date] = key.split('|') as [string, IsoDate]
        const i = index.get(date)
        if (i === undefined) continue
        if (source === 'app_store') {
          storeRating.app_store.count[i] = entry.count
          storeRating.app_store.average[i] =
            entry.count > 0 ? Math.round((entry.weighted / entry.count) * 1000) / 1000 : entry.n > 0 ? Math.round((entry.sum / entry.n) * 1000) / 1000 : null
        } else if (source === 'google_play' && entry.n > 0) {
          storeRating.google_play.average[i] = Math.round((entry.sum / entry.n) * 1000) / 1000
        }
      }

      // New App Store ratings per day: each app's count against its reading before, added up. A
      // day after a gap carries the gap's ratings; a fall, as when Apple removes ratings, counts
      // as none.
      const newRatings = nulls()
      const perApp = new Map<string, { date: IsoDate; value: number }[]>()
      for (const row of snapshots) {
        if (row.source !== 'app_store' || row.dimension !== '' || row.metric !== 'rating_count') continue
        perApp.set(row.appId, [...(perApp.get(row.appId) ?? []), { date: row.date, value: row.value }])
      }
      for (const readings of perApp.values()) {
        readings.sort((a, b) => (a.date < b.date ? -1 : 1))
        readings.slice(1).forEach((reading, n) => {
          const i = index.get(reading.date)
          if (i === undefined) return
          newRatings[i] = (newRatings[i] ?? 0) + Math.max(0, Math.round(reading.value - readings[n]!.value))
        })
      }

      // The App Store rating per country, on the last day that has one.
      const lastDay = snapshots
        .filter((row) => row.source === 'app_store' && row.dimension !== '')
        .reduce<IsoDate | null>((latest, row) => (latest === null || row.date > latest ? row.date : latest), null)
      const countryMap = new Map<string, { count: number; weighted: number }>()
      for (const row of snapshots) {
        if (row.source !== 'app_store' || row.dimension === '' || row.date !== lastDay) continue
        const entry = countryMap.get(row.dimension) ?? { count: 0, weighted: 0 }
        if (row.metric === 'rating_count') entry.count += row.value
        countryMap.set(row.dimension, entry)
      }
      for (const row of snapshots) {
        if (row.source !== 'app_store' || row.dimension === '' || row.date !== lastDay || row.metric !== 'rating_average') continue
        const entry = countryMap.get(row.dimension)
        const appCount = snapshots.find(
          (other) => other.appId === row.appId && other.date === row.date && other.dimension === row.dimension && other.metric === 'rating_count',
        )?.value
        if (entry) entry.weighted += row.value * (appCount ?? 0)
      }
      const countryRatings = [...countryMap.entries()]
        .filter(([, entry]) => entry.count > 0)
        .map(([code, entry]) => ({ code, count: entry.count, average: Math.round((entry.weighted / entry.count) * 100) / 100 }))
        .sort((a, b) => b.count - a.count)

      const sum = (list: number[]) => list.reduce((total, value) => total + value, 0)
      const count = sum(stores.app_store.count) + sum(stores.google_play.count)
      const ratingSum = sum(stores.app_store.ratingSum) + sum(stores.google_play.ratingSum)
      const previousCount = [...before.values()].reduce((total, entry) => total + entry.count, 0)
      const previousSum = [...before.values()].reduce((total, entry) => total + entry.ratingSum, 0)

      return {
        days,
        stores,
        totals: {
          count,
          average: count > 0 ? Math.round((ratingSum / count) * 100) / 100 : null,
          previousCount,
          previousAverage: previousCount > 0 ? Math.round((previousSum / previousCount) * 100) / 100 : null,
        },
        origins: { countries: listOf('country', 'unknown-country'), languages: listOf('language', 'unknown-language') },
        byStars,
        storeRating: { ...storeRating, app_store: { ...storeRating.app_store, newRatings } },
        countryRatings: { date: lastDay, countries: countryRatings },
      }
    })
  },
})

/** The most reviews an alert carries for its evidence. */
const MAX_EVIDENCE = 500

export const getReviewAlerts = defineQuery({
  name: 'get_review_alerts',
  description:
    `Possible review attacks: for each app, the last ${WINDOW_DAYS} days of written reviews against ` +
    `the ${BASELINE_DAYS} days before, looking for a flood of reviews, stars piling up at 5 or 1, ` +
    'reviews out of proportion to downloads, a sudden new country or language, near-identical ' +
    'texts, very short texts, and a jump in App Store ratings. Lists only apps where two or more ' +
    'signs show, with each sign in numbers and the window\'s reviews, the suspicious ones marked. ' +
    'A sign is not proof; it says what to look at.',
  input: z.object({ appId: reviewFilters.appId }),
  async handler(scope, input) {
    return scope.run(async (db) => {
      const { organizationId } = scope
      const through = todayUtc()
      const from = addDays(through, -(WINDOW_DAYS + BASELINE_DAYS))
      const appFilter = input.appId ? eq(reviews.appId, input.appId) : undefined

      const [rows, metrics, names] = await Promise.all([
        db
          .select({
            id: reviews.id,
            appId: reviews.appId,
            store: reviews.store,
            rating: reviews.rating,
            title: reviews.title,
            body: reviews.body,
            author: reviews.author,
            territory: reviews.territory,
            language: reviews.language,
            appVersion: reviews.appVersion,
            createdAt: reviews.createdAt,
          })
          .from(reviews)
          .where(and(eq(reviews.organizationId, organizationId), appFilter, gte(reviews.createdAt, new Date(`${from}T00:00:00.000Z`)))),
        db
          .select({
            appId: metricDaily.appId,
            date: metricDaily.date,
            source: metricDaily.source,
            metric: metricDaily.metric,
            value: sql<number>`max(${metricDaily.value})`,
          })
          .from(metricDaily)
          .where(
            and(
              eq(metricDaily.organizationId, organizationId),
              input.appId ? eq(metricDaily.appId, input.appId) : undefined,
              inArray(metricDaily.source, [...REVIEW_STORES]),
              inArray(metricDaily.metric, ['downloads', 'rating_count']),
              eq(metricDaily.dimension, ''),
              gte(metricDaily.date, addDays(from, -1)),
            ),
          )
          .groupBy(metricDaily.appId, metricDaily.date, metricDaily.source, metricDaily.metric),
        db.select({ id: apps.id, name: apps.name }).from(apps).where(eq(apps.organizationId, organizationId)),
      ])

      const byApp = new Map<string, typeof rows>()
      for (const row of rows) byApp.set(row.appId, [...(byApp.get(row.appId) ?? []), row])

      const alerts = []
      for (const [appId, list] of byApp) {
        const downloads = new Map<IsoDate, number>()
        const ratingTotals = new Map<IsoDate, number>()
        for (const metric of metrics) {
          if (metric.appId !== appId) continue
          if (metric.metric === 'downloads') downloads.set(metric.date, (downloads.get(metric.date) ?? 0) + metric.value)
          if (metric.metric === 'rating_count' && metric.source === 'app_store') ratingTotals.set(metric.date, metric.value)
        }
        // New ratings per day: the change in the running total, where both days have one.
        const ratings = new Map<IsoDate, number>()
        for (const [date, total] of ratingTotals) {
          const before = ratingTotals.get(addDays(date, -1))
          if (before !== undefined && total >= before) ratings.set(date, total - before)
        }

        const detectReviews: DetectReview[] = list.map((review) => ({
          id: review.id,
          createdAt: review.createdAt,
          rating: review.rating,
          title: review.title,
          body: review.body,
          origin: review.store === 'app_store' ? toAlpha2(review.territory) : review.language ? `lang:${primaryLanguage(review.language)}` : null,
        }))
        const detection = detectAttack({ reviews: detectReviews, downloads, ratings, through })
        if (detection.level === 'none') continue

        const flagged = new Set(detection.flagged)
        const windowStart = new Date(`${detection.window.from}T00:00:00.000Z`)
        const evidence = list
          .filter((review) => review.createdAt >= windowStart)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, MAX_EVIDENCE)
          .map((review) => ({
            id: review.id,
            store: review.store,
            rating: review.rating,
            title: review.title,
            body: review.body,
            author: review.author,
            country: toAlpha2(review.territory),
            language: review.language,
            appVersion: review.appVersion,
            createdAt: review.createdAt.toISOString(),
            flagged: flagged.has(review.id),
          }))
        alerts.push({
          appId,
          appName: names.find((app) => app.id === appId)?.name ?? 'App',
          stores: [...new Set(list.map((review) => review.store))].sort(),
          ...detection,
          flaggedCount: detection.flagged.length,
          reviews: evidence,
        })
      }
      alerts.sort((a, b) => (a.level === b.level ? b.signals.length - a.signals.length : a.level === 'likely' ? -1 : 1))
      return { through, alerts }
    })
  },
})

/** The days a rating's move and the recent reviews are measured over. */
const OVERVIEW_DAYS = 30
/** How far back to look for a store's latest rating: one older than this is out of date. */
const RATING_LOOKBACK_DAYS = 90

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places

export const getRatingsOverview = defineQuery({
  name: 'get_ratings_overview',
  description:
    'How each app is rated and what waits for an answer, for every app or one: the store ratings ' +
    `(all ratings, with or without text) as the stores last reported them and how they moved over ` +
    `${OVERVIEW_DAYS} days (App Store average and number of ratings, Google Play average); the written ` +
    `reviews ever, and those of the last ${OVERVIEW_DAYS} days against the ${OVERVIEW_DAYS} before (count, average stars); ` +
    `and the reviews still to do, how many of them gave ${LOW_RATING} stars or fewer, and the oldest.`,
  input: z.object({ appId: reviewFilters.appId }),
  async handler(scope, input) {
    return scope.run(async (db) => {
      const { organizationId } = scope
      const today = todayUtc()
      const now = Date.now()
      // Raw SQL takes no Date parameters; the times go in as text, cast.
      const recentFrom = sql`${new Date(now - OVERVIEW_DAYS * 86_400_000).toISOString()}::timestamptz`
      const previousFrom = sql`${new Date(now - 2 * OVERVIEW_DAYS * 86_400_000).toISOString()}::timestamptz`
      const byApp = input.appId ? eq(reviews.appId, input.appId) : undefined

      const [written, snapshots] = await Promise.all([
        db
          .select({
            appId: reviews.appId,
            total: sql<number>`count(*)::int`,
            recent: sql<number>`count(*) filter (where ${reviews.createdAt} >= ${recentFrom})::int`,
            recentSum: sql<number>`coalesce(sum(${reviews.rating}) filter (where ${reviews.createdAt} >= ${recentFrom}), 0)::int`,
            previous: sql<number>`count(*) filter (where ${reviews.createdAt} >= ${previousFrom} and ${reviews.createdAt} < ${recentFrom})::int`,
            previousSum: sql<number>`coalesce(sum(${reviews.rating}) filter (where ${reviews.createdAt} >= ${previousFrom} and ${reviews.createdAt} < ${recentFrom}), 0)::int`,
            todo: sql<number>`count(*) filter (where ${reviews.doneAt} is null)::int`,
            todoLow: sql<number>`count(*) filter (where ${reviews.doneAt} is null and ${reviews.rating} <= ${LOW_RATING})::int`,
            oldestTodo: sql<Date | null>`min(${reviews.createdAt}) filter (where ${reviews.doneAt} is null)`,
          })
          .from(reviews)
          .where(and(eq(reviews.organizationId, organizationId), byApp))
          .groupBy(reviews.appId),
        db
          .select({
            appId: metricDaily.appId,
            date: metricDaily.date,
            source: metricDaily.source,
            metric: metricDaily.metric,
            value: sql<number>`max(${metricDaily.value})`,
          })
          .from(metricDaily)
          .where(
            and(
              eq(metricDaily.organizationId, organizationId),
              input.appId ? eq(metricDaily.appId, input.appId) : undefined,
              inArray(metricDaily.source, [...REVIEW_STORES]),
              inArray(metricDaily.metric, ['rating_average', 'rating_count']),
              eq(metricDaily.dimension, ''),
              gte(metricDaily.date, addDays(today, -RATING_LOOKBACK_DAYS)),
            ),
          )
          .groupBy(metricDaily.appId, metricDaily.date, metricDaily.source, metricDaily.metric),
      ])

      // Each app's rating in each store: the latest reading, and the reading on or just after the
      // day the period before it starts, for how it moved.
      type Series = Map<IsoDate, number>
      const series = new Map<string, Series>()
      for (const row of snapshots) {
        const key = `${row.appId}|${row.source}|${row.metric}`
        const entry = series.get(key) ?? new Map()
        entry.set(row.date, Number(row.value))
        series.set(key, entry)
      }
      const reading = (appId: string, source: Store, metric: string) => {
        const entry = series.get(`${appId}|${source}|${metric}`)
        if (!entry || entry.size === 0) return null
        const dates = [...entry.keys()].sort()
        const last = dates[dates.length - 1]!
        const since = addDays(last, -OVERVIEW_DAYS)
        const first = dates.find((date) => date >= since) ?? last
        return { date: last, value: entry.get(last)!, before: first === last ? null : entry.get(first)! }
      }

      const appIds = new Set([...written.map((row) => row.appId), ...snapshots.map((row) => row.appId)])
      const list = [...appIds].map((appId) => {
        const iosAverage = reading(appId, 'app_store', 'rating_average')
        const iosCount = reading(appId, 'app_store', 'rating_count')
        const playAverage = reading(appId, 'google_play', 'rating_average')
        const row = written.find((entry) => entry.appId === appId)
        return {
          appId,
          appStore: iosAverage
            ? {
                rating: round(iosAverage.value),
                change: iosAverage.before === null ? null : round(iosAverage.value - iosAverage.before),
                count: iosCount ? Math.round(iosCount.value) : null,
                /** Ratings given over the period: the count's rise. */
                newRatings: iosCount && iosCount.before !== null ? Math.max(0, Math.round(iosCount.value - iosCount.before)) : null,
                date: iosAverage.date,
              }
            : null,
          googlePlay: playAverage
            ? {
                rating: round(playAverage.value),
                change: playAverage.before === null ? null : round(playAverage.value - playAverage.before),
                date: playAverage.date,
              }
            : null,
          reviews: {
            total: row?.total ?? 0,
            count: row?.recent ?? 0,
            average: row && row.recent > 0 ? round(row.recentSum / row.recent) : null,
            previousCount: row?.previous ?? 0,
            previousAverage: row && row.previous > 0 ? round(row.previousSum / row.previous) : null,
          },
          todo: row?.todo ?? 0,
          todoLow: row?.todoLow ?? 0,
          oldestTodo: row?.oldestTodo ? new Date(row.oldestTodo).toISOString() : null,
        }
      })

      // Every app together. The App Store's ratings weighted by how many each app has; Google Play
      // gives no count, so its apps count alike.
      const ios = list.filter((app) => app.appStore && app.appStore.count)
      const iosCount = ios.reduce((sum, app) => sum + app.appStore!.count!, 0)
      const play = list.filter((app) => app.googlePlay)
      const recent = written.reduce((sum, row) => sum + row.recent, 0)
      const previous = written.reduce((sum, row) => sum + row.previous, 0)
      const recentSum = written.reduce((sum, row) => sum + row.recentSum, 0)
      const previousSum = written.reduce((sum, row) => sum + row.previousSum, 0)
      const newRatings = list.filter((app) => app.appStore?.newRatings != null)
      // How the combined ratings moved: each app's move, weighted as its rating is, over the apps
      // that have a reading from the start of the period to compare with.
      const iosMoved = ios.filter((app) => app.appStore!.change !== null)
      const iosMovedCount = iosMoved.reduce((sum, app) => sum + app.appStore!.count!, 0)
      const playMoved = play.filter((app) => app.googlePlay!.change !== null)

      return {
        days: OVERVIEW_DAYS,
        lowRating: LOW_RATING,
        apps: list,
        totals: {
          appStore:
            iosCount > 0
              ? {
                  rating: round(ios.reduce((sum, app) => sum + app.appStore!.rating * app.appStore!.count!, 0) / iosCount),
                  change: iosMovedCount > 0 ? round(iosMoved.reduce((sum, app) => sum + app.appStore!.change! * app.appStore!.count!, 0) / iosMovedCount) : null,
                  count: iosCount,
                  newRatings: newRatings.length > 0 ? newRatings.reduce((sum, app) => sum + app.appStore!.newRatings!, 0) : null,
                }
              : null,
          googlePlay:
            play.length > 0
              ? {
                  rating: round(play.reduce((sum, app) => sum + app.googlePlay!.rating, 0) / play.length),
                  change: playMoved.length > 0 ? round(playMoved.reduce((sum, app) => sum + app.googlePlay!.change!, 0) / playMoved.length) : null,
                }
              : null,
          reviews: {
            total: written.reduce((sum, row) => sum + row.total, 0),
            count: recent,
            average: recent > 0 ? round(recentSum / recent) : null,
            previousCount: previous,
            previousAverage: previous > 0 ? round(previousSum / previous) : null,
          },
          todo: list.reduce((sum, app) => sum + app.todo, 0),
          todoLow: list.reduce((sum, app) => sum + app.todoLow, 0),
          /** Apps whose rating fell in either store over the period. */
          falling: list.filter((app) => (app.appStore?.change ?? 0) < 0 || (app.googlePlay?.change ?? 0) < 0).length,
        },
      }
    })
  },
})
