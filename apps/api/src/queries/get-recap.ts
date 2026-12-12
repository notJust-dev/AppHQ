import { and, asc, eq, gte, inArray, lte, max, min, sql } from 'drizzle-orm'
import { z } from 'zod'
import { apps, metricDaily } from '../db/schema.js'
import {
  addDays,
  addMonths,
  daysInMonth,
  eachDay,
  monthOf,
  monthRange,
  recapMonthFor,
  todayUtc,
  type DateRange,
  type IsoDate,
  type IsoMonth,
} from '../lib/dates.js'
import { RECAP, REPORTING_DELAY_DAYS, SOCIAL_SOURCES, STORE_SOURCES, type Source } from '../metrics/catalog.js'
import { lastCompleteDay } from '../metrics/complete.js'
import type { Scope } from '../organizations/scope.js'
import { defineQuery } from './define.js'
import { buildSeries, type MetricRow } from './get-app-timeline.js'

/** How many calendar months the revenue history on the recap goes back, the recap's included. */
export const RECAP_MONTHS = 12

/** The record needs this many months before "best month yet" means anything. */
const RECORD_MIN_MONTHS = 3

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export const recapInput = z.object({
  month: z
    .string()
    .regex(MONTH, 'must be a month as YYYY-MM')
    .refine((month) => month <= monthOf(todayUtc()), 'must not be a month that has not started')
    .optional()
    .describe('The month, as YYYY-MM (UTC). The current recap when left out: see recapMonthFor.'),
})

/** Sums of floats drift (32233.989999999998); money leaves the API rounded to the cent. */
const toCents = (amount: number) => Math.round(amount * 100) / 100

/** The sources behind the recap's numbers; others (Search Console) don't hold its status back. */
const RECAP_SOURCES = [...new Set(RECAP.flatMap((definition) => definition.sources))] as Source[]

/** Funnel metrics on top of the headline ones, all from RevenueCat. */
const FUNNEL_METRICS = ['trial_conversions', 'trials_pending'] as const

type Row = MetricRow & { appId: string }

const sumValues = (values: (number | null)[]) => {
  const present = values.filter((value): value is number => value !== null)
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0)
}

/**
 * The days a total is compared over, like for like: days 1 to N of the month, where N is the
 * day the total is complete through, against days 1 to N of the month before, cut to that
 * month's length. Once the month is complete through its last day, the two whole months.
 */
export function comparedDays(month: IsoMonth, through: IsoDate): { current: DateRange; previous: DateRange } {
  const current = monthRange(month)
  const previousMonth = addMonths(month, -1)
  const previous = monthRange(previousMonth)
  if (through >= current.to) return { current, previous }
  const n = Math.min(Number(through.slice(8, 10)), daysInMonth(previousMonth))
  return {
    current: { from: current.from, to: through },
    previous: { from: previous.from, to: `${previousMonth}-${String(n).padStart(2, '0')}` },
  }
}

/**
 * One headline metric over the month. `value` is everything that has arrived: a total, or for a
 * level such as MRR the latest value. `compare` sets it against the month before like for like:
 * a total over the same days of both months (days 1 to N, where N is the last day the metric is
 * complete through, or the whole months once it is complete), a level against the previous
 * month's last value. Null when the metric has no value or history does not reach the previous
 * month.
 */
function headline(
  definition: (typeof RECAP)[number],
  rows: Row[],
  month: IsoMonth,
  comparable: boolean,
) {
  const round = (value: number) => (definition.unit === 'usd' ? toCents(value) : value)
  const current = monthRange(month)
  const previousMonth = addMonths(month, -1)
  const days = eachDay(current)
  const inMonth = rows.filter((row) => row.date >= current.from && row.date <= current.to)
  const [series] = buildSeries([definition], inMonth, days)
  if (!series) throw new Error(`no series for ${definition.key}`)

  // What has arrived, every source as far as it has reported.
  const arrived =
    definition.aggregate === 'last'
      ? series.summary
      : sumValues(series.sources.map((part) => sumValues(part.values)))
  const value = arrived === null ? null : round(arrived)

  // The last day the total is complete through: where it stops for late sources, or else the
  // last day anything reported.
  const lastReported = series.values.findLastIndex((entry) => entry !== null)
  const through: IsoDate | null = series.completeThrough ?? (lastReported >= 0 ? (days[lastReported] ?? null) : null)

  let compare: { current: number; previous: number; through: IsoDate; previousThrough: IsoDate } | null = null
  if (value !== null && through !== null && comparable) {
    const before = monthRange(previousMonth)
    if (definition.aggregate === 'last') {
      const [earlier] = buildSeries([definition], rows.filter((row) => row.date >= before.from && row.date <= before.to), eachDay(before))
      if (earlier?.summary != null) {
        compare = { current: value, previous: round(earlier.summary), through, previousThrough: before.to }
      }
    } else {
      const days = comparedDays(month, through)
      const sumOver = ({ from, to }: DateRange) =>
        rows
          .filter((row) => row.metric === definition.metric && (definition.sources as readonly string[]).includes(row.source))
          .filter((row) => row.date >= from && row.date <= to)
          .reduce((total, row) => total + row.value, 0)
      compare = {
        current: round(sumOver(days.current)),
        previous: round(sumOver(days.previous)),
        through: days.current.to,
        previousThrough: days.previous.to,
      }
    }
  }

  return {
    key: definition.key,
    label: definition.label,
    unit: definition.unit,
    aggregate: definition.aggregate,
    value,
    /** Whether `value` can be set against the previous month; see `compare`. */
    comparable: compare !== null,
    compare,
    /** The last day the metric is complete through in the month; null with no data. */
    through,
    /** One value per day of the month, null where nothing reported or the total is not complete. */
    daily: series.values,
  }
}

/** The recap of one month for one organization, as of `now`. */
export async function loadRecap(scope: Scope, month: IsoMonth, now: Date = new Date()) {
  return scope.run(async (db) => {
    const { organizationId } = scope
    const current = monthRange(month)
    const previousMonth = addMonths(month, -1)
    const previous = monthRange(previousMonth)
    const metrics = [...new Set([...RECAP.map((definition) => definition.metric), ...FUNNEL_METRICS])]
    const activeApp = and(eq(apps.id, metricDaily.appId), eq(apps.isActive, true))
    const inOrganization = and(eq(metricDaily.organizationId, organizationId), eq(metricDaily.dimension, ''))

    const [appRows, firstDays, rows, lastDays, monthly] = await Promise.all([
      db
        .select({ id: apps.id, name: apps.name, kind: apps.kind, color: apps.color })
        .from(apps)
        .where(and(eq(apps.organizationId, organizationId), eq(apps.isActive, true)))
        .orderBy(asc(apps.name)),
      // History starts at an app's first sync, so a new app has nothing to compare against.
      db
        .select({ appId: metricDaily.appId, firstDay: min(metricDaily.date) })
        .from(metricDaily)
        .where(eq(metricDaily.organizationId, organizationId))
        .groupBy(metricDaily.appId),
      db
        .select({
          appId: metricDaily.appId,
          date: metricDaily.date,
          source: metricDaily.source,
          metric: metricDaily.metric,
          value: metricDaily.value,
        })
        .from(metricDaily)
        .innerJoin(apps, activeApp)
        .where(and(inOrganization, gte(metricDaily.date, previous.from), lte(metricDaily.date, current.to), inArray(metricDaily.metric, metrics))),
      // How far each source has reported, up to the month's end.
      db
        .select({ source: metricDaily.source, lastDay: max(metricDaily.date) })
        .from(metricDaily)
        .innerJoin(apps, activeApp)
        .where(and(inOrganization, lte(metricDaily.date, current.to), inArray(metricDaily.source, RECAP_SOURCES)))
        .groupBy(metricDaily.source),
      // Revenue per calendar month over all history, for the bars and the record.
      db
        .select({
          month: sql<string>`to_char(${metricDaily.date}, 'YYYY-MM')`,
          revenue: sql<number>`sum(${metricDaily.value})`.mapWith(Number),
          firstDay: min(metricDaily.date),
        })
        .from(metricDaily)
        .innerJoin(apps, activeApp)
        .where(and(inOrganization, eq(metricDaily.metric, 'revenue'), eq(metricDaily.source, 'revenuecat'), lte(metricDaily.date, current.to)))
        .groupBy(sql`1`),
    ])

    const today = todayUtc(now)
    const running = today <= current.to

    // Which days the numbers cover, and what they still wait for.
    const reached = new Map<string, IsoDate>()
    for (const { source, lastDay } of lastDays) if (lastDay) reached.set(source, lastDay)
    const complete = lastCompleteDay(reached)
    const newest = [...reached.values()].reduce<IsoDate | null>((last, day) => (last === null || day > last ? day : last), null)
    const coveredTo = complete.through && complete.through >= current.from ? complete.through : null
    // The sources still reporting (late ones, and the newest) that haven't reached the month's
    // end. One that stopped long before the others doesn't count; see lastCompleteDay.
    const behind = [...reached]
      .filter(([source, day]) => day < current.to && (complete.waitingFor.includes(source) || day === newest))
      .map(([source]) => source)
      .sort()
    const final = !running && coveredTo === current.to && complete.waitingFor.length === 0
    const delayOf = (sources: string[]) => Math.max(0, ...sources.map((source) => REPORTING_DELAY_DAYS[source as Source] ?? 1))
    const finalBy = final || reached.size === 0 ? null : addDays(current.to, delayOf(behind.length > 0 ? behind : [...reached.keys()]))

    // A total is comparable when every app with numbers for it has history from before the
    // previous month began, as on the overview.
    const firstDayByApp = new Map(firstDays.map((row) => [row.appId, row.firstDay]))
    const appComparable = (appId: string) => {
      const firstDay = firstDayByApp.get(appId)
      return firstDay != null && firstDay <= previous.from
    }

    const headlines = RECAP.map((definition) => {
      const own = rows.filter(
        (row) => row.metric === definition.metric && (definition.sources as readonly string[]).includes(row.source),
      )
      const reporting = new Set(own.filter((row) => row.date >= current.from).map((row) => row.appId))
      const comparable = reporting.size > 0 && [...reporting].every(appComparable)
      return headline(definition, own, month, comparable)
    })

    // Revenue per app over the month, everything that has arrived.
    const revenueByApp = new Map<string, number>()
    for (const row of rows) {
      if (row.metric !== 'revenue' || row.source !== 'revenuecat' || row.date < current.from) continue
      revenueByApp.set(row.appId, (revenueByApp.get(row.appId) ?? 0) + row.value)
    }
    const appRevenue = appRows
      .filter((app) => revenueByApp.has(app.id))
      .map((app) => ({ app: { id: app.id, name: app.name, kind: app.kind, color: app.color }, revenue: toCents(revenueByApp.get(app.id) ?? 0) }))
      .sort((a, b) => b.revenue - a.revenue || a.app.name.localeCompare(b.app.name))

    // The portfolio's funnel over the month, as get_app_flow adds it up for one app.
    const total = (metric: string, sources: readonly string[]) => {
      const parts = rows.filter((row) => row.date >= current.from && row.metric === metric && sources.includes(row.source))
      return parts.length === 0 ? null : parts.reduce((sum, row) => sum + row.value, 0)
    }
    const funnel = {
      socialViews: total('views', SOCIAL_SOURCES),
      downloads: total('downloads', STORE_SOURCES),
      trials: total('trials', ['revenuecat']),
      trialsConverted: total('trial_conversions', ['revenuecat']),
      /** Trials started in the month that are still running. */
      trialsRunning: total('trials_pending', ['revenuecat']),
    }

    // Revenue per month, up to the last twelve ending with this one. A first month that history
    // only partly covers is left out, so it doesn't read as a slow month.
    const byMonth = new Map(monthly.map((row) => [row.month, row.revenue]))
    const firstRevenueDay = monthly.reduce<IsoDate | null>(
      (first, row) => (row.firstDay && (first === null || row.firstDay < first) ? row.firstDay : first),
      null,
    )
    // Every month history fully covers, up to this one; a month inside it with no rows earned 0.
    const onRecord: IsoMonth[] = []
    if (firstRevenueDay !== null) {
      const firstFull = firstRevenueDay.endsWith('-01') ? monthOf(firstRevenueDay) : addMonths(monthOf(firstRevenueDay), 1)
      for (let entry = firstFull; entry <= month; entry = addMonths(entry, 1)) onRecord.push(entry)
    }
    const revenueIn = (entry: IsoMonth) => toCents(byMonth.get(entry) ?? 0)
    const months = onRecord.slice(-RECAP_MONTHS).map((entry) => ({ month: entry, revenue: revenueIn(entry) }))
    // The record is every month on record, not only the twelve shown.
    const thisMonth = revenueIn(month)
    const bestMonth =
      onRecord.length >= RECORD_MIN_MONTHS && thisMonth > 0 && onRecord.every((entry) => entry === month || revenueIn(entry) < thisMonth)

    return {
      month,
      previousMonth,
      range: current,
      /** The days the numbers cover so far: from the 1st to the last day every source reached. */
      covers: coveredTo ? { from: current.from, to: coveredTo } : null,
      status: {
        /** Every source has reported the whole month: the numbers won't change. */
        final,
        /** The month has not ended yet (it is its last day, or earlier). */
        running,
        /** Sources that have not reported the month's last days yet. */
        waitingFor: final ? [] : behind,
        /** About when the numbers should be final, from each source's usual delay; null when final. */
        finalBy,
      },
      days: eachDay(current),
      headlines,
      appRevenue,
      funnel,
      months,
      bestMonth,
    }
  })
}

export type Recap = Awaited<ReturnType<typeof loadRecap>>

export const getRecap = defineQuery({
  name: 'get_recap',
  description:
    'The monthly recap of the whole portfolio, for shareable cards: for one calendar month ' +
    '(YYYY-MM, UTC; by default the current recap, which is the month before until the last day ' +
    'of a month, then that month), the headline numbers (MRR, revenue in USD, downloads, social ' +
    'views, active subscriptions, trials started, new customers) each with a daily series and a ' +
    'like-for-like comparison with the month before (totals over the same days of both months; ' +
    'levels such as MRR against the last value of the month before; none when history does not ' +
    'reach that month), revenue per app, the funnel from social views to converted trials, ' +
    'revenue per calendar month for up to twelve months and whether this one is the best on ' +
    'record. `status` says whether the numbers are final, and if not which sources are still ' +
    'reporting and about when they will be. A null value means no source reported it, not zero.',
  input: recapInput,
  handler: (scope, input) => loadRecap(scope, input.month ?? recapMonthFor()),
})
