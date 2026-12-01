/** Calendar days travel through the API as 'YYYY-MM-DD' strings, always UTC. */
export type IsoDate = string

export interface DateRange {
  /** Inclusive. */
  from: IsoDate
  /** Inclusive. */
  to: IsoDate
}

const DAY_MS = 86_400_000

export function toIsoDate(d: Date): IsoDate {
  return d.toISOString().slice(0, 10)
}

export function parseIsoDate(s: IsoDate): Date {
  return new Date(`${s}T00:00:00.000Z`)
}

export function todayUtc(now: Date = new Date()): IsoDate {
  return toIsoDate(now)
}

export function addDays(s: IsoDate, n: number): IsoDate {
  return toIsoDate(new Date(parseIsoDate(s).getTime() + n * DAY_MS))
}

/** Number of days in the range, counting both ends. */
export function rangeLength({ from, to }: DateRange): number {
  return Math.round((parseIsoDate(to).getTime() - parseIsoDate(from).getTime()) / DAY_MS) + 1
}

export function eachDay(range: DateRange): IsoDate[] {
  const days: IsoDate[] = []
  for (let i = 0, n = rangeLength(range); i < n; i++) days.push(addDays(range.from, i))
  return days
}

/** The range of the same length that ends the day before `range` starts. */
export function previousPeriod(range: DateRange): DateRange {
  const length = rangeLength(range)
  return { from: addDays(range.from, -length), to: addDays(range.from, -1) }
}

/** The last `days` days ending today (UTC). Connectors re-fetch this window on every run. */
export function trailingRange(days: number, now: Date = new Date()): DateRange {
  const to = todayUtc(now)
  return { from: addDays(to, -(days - 1)), to }
}

/** A calendar month, as 'YYYY-MM' (UTC). */
export type IsoMonth = string

/** The month a day falls in. */
export function monthOf(day: IsoDate): IsoMonth {
  return day.slice(0, 7)
}

/** The month `n` months after `month` (before it, for a negative `n`). */
export function addMonths(month: IsoMonth, n: number): IsoMonth {
  const [year, index] = month.split('-').map(Number) as [number, number]
  const total = year * 12 + (index - 1) + n
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`
}

/** How many days a month has: 28 to 31. */
export function daysInMonth(month: IsoMonth): number {
  const [year, index] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, index, 0)).getUTCDate()
}

/** The month's first and last day. */
export function monthRange(month: IsoMonth): DateRange {
  return { from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` }
}

/**
 * The month the recap is about on `now`'s day (UTC): the month itself on its last day, the
 * month before on every other day. So there is always one current recap, and it moves to the
 * new month on that month's last day.
 */
export function recapMonthFor(now: Date = new Date()): IsoMonth {
  const today = todayUtc(now)
  return monthOf(addDays(today, 1)) === monthOf(today) ? addMonths(monthOf(today), -1) : monthOf(today)
}
