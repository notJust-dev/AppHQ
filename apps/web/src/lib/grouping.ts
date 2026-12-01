// Day arithmetic on `YYYY-MM-DD` in UTC. Kept here rather than taken from range.ts, which
// imports this module for the address's `?by=`.
const DAY_MS = 86_400_000
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`)
const addDays = (iso: string, days: number) => new Date(utc(iso).getTime() + days * DAY_MS).toISOString().slice(0, 10)
const dayCount = ({ from, to }: { from: string; to: string }) => Math.round((utc(to).getTime() - utc(from).getTime()) / DAY_MS) + 1

/**
 * How a chart's days are put together: one bar or point per day, per week (Monday to Sunday),
 * per calendar month or per calendar quarter. Only the charts change; totals and comparisons
 * are over the range's days as before.
 */
export const GROUPINGS = ['day', 'week', 'month', 'quarter'] as const

export type Grouping = (typeof GROUPINGS)[number]

export const GROUPING_LABELS: Record<Grouping, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
}

/** A chart's name by its grouping: "Weekly downloads". */
export const GROUPING_ADJECTIVES: Record<Grouping, string> = {
  day: 'Daily',
  week: 'Weekly',
  month: 'Monthly',
  quarter: 'Quarterly',
}

/**
 * The groupings that make sense for a range of `days`: no 365 hairline days, and no single bar
 * for a week of weeks.
 */
export function allowedGroupings(days: number): Grouping[] {
  return GROUPINGS.filter((by) => {
    if (by === 'day') return days <= 92
    if (by === 'week') return days >= 14
    if (by === 'month') return days >= 60
    return days >= 180
  })
}

/** What a range is grouped by when nobody chose: days up to a month, weeks up to a quarter. */
export function defaultGrouping(days: number): Grouping {
  return days <= 31 ? 'day' : days <= 92 ? 'week' : 'month'
}

/** The grouping chosen in the address when it suits the range, or else the range's default. */
export function resolveGrouping(chosen: Grouping | undefined, days: number): Grouping {
  return chosen && allowedGroupings(days).includes(chosen) ? chosen : defaultGrouping(days)
}

/** One bar or point of a grouped chart: the range's days that fall in one week, month or quarter. */
export interface Period {
  /** The first and last day of the range in it. */
  from: string
  to: string
  /** Where those days sit in the range's list of days, both ends included. */
  first: number
  last: number
  /** How many of its days the range covers, and how many it has in all. */
  days: number
  calendarDays: number
}

/** Whether the range leaves out some of a period's days, as at the ends of a range. */
export const isPartial = (period: Period) => period.days < period.calendarDays

const weekday = (iso: string) => (utc(iso).getUTCDay() + 6) % 7 // Monday is 0
const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`
const nextMonth = (iso: string) => addDays(`${iso.slice(0, 7)}-28`, 4).slice(0, 7) + '-01'
const quarterStart = (iso: string) => {
  const month = Math.floor((Number(iso.slice(5, 7)) - 1) / 3) * 3 + 1
  return `${iso.slice(0, 4)}-${String(month).padStart(2, '0')}-01`
}

/** The calendar days of the week, month or quarter a day falls in. */
function calendarPeriod(day: string, by: Grouping): { from: string; to: string } {
  if (by === 'day') return { from: day, to: day }
  if (by === 'week') {
    const from = addDays(day, -weekday(day))
    return { from, to: addDays(from, 6) }
  }
  const from = by === 'month' ? monthStart(day) : quarterStart(day)
  let end = nextMonth(from)
  if (by === 'quarter') end = nextMonth(nextMonth(end))
  return { from, to: addDays(end, -1) }
}

/** The range's days, consecutive and in order, put together into periods. */
export function periodsOf(days: string[], by: Grouping): Period[] {
  const periods: Period[] = []
  let start: string | null = null
  for (const [index, day] of days.entries()) {
    const calendar = calendarPeriod(day, by)
    const current = periods.at(-1)
    if (current && start === calendar.from) {
      current.to = day
      current.last = index
      current.days += 1
      continue
    }
    start = calendar.from
    periods.push({ from: day, to: day, first: index, last: index, days: 1, calendarDays: dayCount(calendar) })
  }
  return periods
}

type Values = readonly (number | null | undefined)[]

/**
 * A daily series over periods: each period's total for flows such as downloads, or its latest
 * value for levels such as MRR. A period no day of which has a value is null, as a day is.
 */
export function groupValues(periods: Period[], values: Values, aggregate: 'sum' | 'last' = 'sum'): (number | null)[] {
  return periods.map((period) => {
    let result: number | null = null
    for (let index = period.first; index <= period.last; index++) {
      const value = values[index]
      if (value === null || value === undefined) continue
      result = aggregate === 'last' ? value : (result ?? 0) + value
    }
    return result
  })
}

/**
 * A rate over periods, worked out from each period's totals rather than by averaging its days:
 * a week's click-through rate is its clicks over its impressions. Only days that have both
 * count, so a day missing one side does not tilt the rate.
 */
export function groupRatio(periods: Period[], top: Values, bottom: Values): (number | null)[] {
  return periods.map((period) => {
    let sumTop = 0
    let sumBottom = 0
    for (let index = period.first; index <= period.last; index++) {
      const above = top[index]
      const below = bottom[index]
      if (above === null || above === undefined || below === null || below === undefined) continue
      sumTop += above
      sumBottom += below
    }
    return sumBottom > 0 ? sumTop / sumBottom : null
  })
}

const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const dayOnly = new Intl.DateTimeFormat('en-US', { day: 'numeric', timeZone: 'UTC' })
const monthYear = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const shortMonth = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
const shortMonthYear = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const quarterName = (iso: string) => `Q${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1} ${iso.slice(0, 4)}`

/** A period in full, for a tooltip or a table row: "Oct 6", "Oct 6 – 12", "October 2026", "Q4 2026". */
export function formatPeriod(period: Period, by: Grouping): string {
  if (by === 'day') return monthDay.format(utc(period.from))
  if (by === 'month') return monthYear.format(utc(period.from))
  if (by === 'quarter') return quarterName(period.from)
  if (period.from === period.to) return monthDay.format(utc(period.from))
  const sameMonth = period.from.slice(0, 7) === period.to.slice(0, 7)
  return `${monthDay.format(utc(period.from))} – ${(sameMonth ? dayOnly : monthDay).format(utc(period.to))}`
}

/**
 * A period on a date axis, kept short: a week by its first day, a month by its name (with the
 * year when the periods reach into another year), a quarter as "Q4 2026".
 */
export function formatTick(period: Period, by: Grouping, periods: readonly Period[]): string {
  if (by === 'day' || by === 'week') return monthDay.format(utc(period.from))
  if (by === 'quarter') return quarterName(period.from)
  const years = new Set(periods.map((each) => each.from.slice(0, 4)))
  return (years.size > 1 ? shortMonthYear : shortMonth).format(utc(period.from))
}

/** "4 of 7 days", for a period the range covers only in part; empty otherwise. */
export const coverage = (period: Period) => (isPartial(period) ? `${period.days} of ${period.calendarDays} days` : '')
