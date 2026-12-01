import { retainSearchParams, stripSearchParams } from '@tanstack/react-router'
import { z } from 'zod'
import { GROUPINGS } from '@/lib/grouping'

/** A span of whole days, both ends included, as `YYYY-MM-DD` in UTC. */
export interface Dates {
  from: string
  to: string
}

const DAY_MS = 86_400_000
const isoDate = (d: Date) => d.toISOString().slice(0, 10)
const parse = (iso: string) => new Date(`${iso}T00:00:00Z`)
export const addDays = (iso: string, days: number) => isoDate(new Date(parse(iso).getTime() + days * DAY_MS))

/** The days a span covers, both ends included. */
export const dayCount = ({ from, to }: Dates) => Math.round((parse(to).getTime() - parse(from).getTime()) / DAY_MS) + 1

/**
 * The last day any range reaches: yesterday (UTC). Today is never complete, and most sources
 * report a day late.
 */
export const lastDay = (now: Date = new Date()) => isoDate(new Date(now.getTime() - DAY_MS))

/** How far back a custom range can start: about as far back as sources are first synced. */
export const HISTORY_DAYS = 400
export const firstDay = (now: Date = new Date()) => addDays(lastDay(now), -(HISTORY_DAYS - 1))

const trailing = (days: number) => (last: string) => ({ from: addDays(last, -(days - 1)), to: last })
const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`

/**
 * The ranges offered by name. Each one moves with the calendar, so a saved link to one keeps
 * showing the latest days. `dates` takes the last day a range may reach; a range that has no
 * complete day yet, such as this month on the 1st, gives null.
 */
const PRESETS = {
  '7d': { label: 'Last 7 days', dates: trailing(7) },
  '14d': { label: 'Last 14 days', dates: trailing(14) },
  '28d': { label: 'Last 28 days', dates: trailing(28) },
  '90d': { label: 'Last 90 days', dates: trailing(90) },
  '12m': { label: 'Last 12 months', dates: trailing(365) },
  'this-month': {
    label: 'This month',
    // Today's month: the month after yesterday's when today is the 1st.
    dates: (last: string) => {
      const from = monthStart(addDays(last, 1))
      return from <= last ? { from, to: last } : null
    },
  },
  'last-month': {
    label: 'Last month',
    dates: (last: string) => {
      const to = addDays(monthStart(addDays(last, 1)), -1)
      return { from: monthStart(to), to }
    },
  },
  ytd: {
    label: 'Year to date',
    dates: (last: string) => {
      const from = `${addDays(last, 1).slice(0, 4)}-01-01`
      return from <= last ? { from, to: last } : null
    },
  },
} satisfies Record<string, { label: string; dates: (last: string) => Dates | null }>

export type RangeKey = keyof typeof PRESETS

export const RANGE_KEYS = Object.keys(PRESETS) as [RangeKey, ...RangeKey[]]

export const RANGE_LABELS = Object.fromEntries(RANGE_KEYS.map((key) => [key, PRESETS[key].label])) as Record<
  RangeKey,
  string
>

/** The range a page shows when the address names none. */
export const DEFAULT_RANGE: RangeKey = '28d'

/** A named range's dates, or null when it has no complete day yet. */
export const presetDates = (key: RangeKey, now: Date = new Date()): Dates | null => PRESETS[key].dates(lastDay(now))

const isoDay = z.iso.date().optional().catch(undefined)

/**
 * The search params every dashboard page carries: `?range=` for a named range, or `?from=` and
 * `?to=` for chosen days, which win when both are there; `?by=` for how charts group the days;
 * and `?app=` for the one app the numbers are limited to, if any. Unknown values fall back to 28 days and to every app.
 */
export const dashboardSearchSchema = z.object({
  range: z.enum(RANGE_KEYS).default(DEFAULT_RANGE).catch(DEFAULT_RANGE),
  from: isoDay,
  to: isoDay,
  /** How charts group the days; when left out, or unsuited to the range, the range decides. */
  by: z.enum(GROUPINGS).optional().catch(undefined),
  app: z.uuid().optional().catch(undefined),
})

type DashboardSearch = z.infer<typeof dashboardSearchSchema>

/** The part of the address that says which days a page shows. */
export type RangeSearch = Pick<DashboardSearch, 'range' | 'from' | 'to'>

/**
 * The app, range and grouping stay as the person moves from page to page, until they choose
 * others: a link that names none keeps the ones in the address. The default range stays out of
 * the address, so the bare `/` stays bare for the landing page.
 */
export const dashboardSearchMiddlewares = [
  stripSearchParams<DashboardSearch>({ range: DEFAULT_RANGE }),
  retainSearchParams<DashboardSearch>(['range', 'from', 'to', 'by', 'app']),
]

/** The days chosen in the address, kept within the days there is data for; null if none. */
function customDates(search: RangeSearch, now: Date): Dates | null {
  if (!search.from || !search.to) return null
  const to = search.to < lastDay(now) ? search.to : lastDay(now)
  return search.from <= to ? { from: search.from, to } : null
}

export interface Range extends Dates {
  /** The named range shown, or null for chosen days. */
  preset: RangeKey | null
  days: number
}

/**
 * The days a page shows. Chosen days win over a named range; a named range with no complete
 * day yet falls back to the default.
 */
export function resolveRange(search: RangeSearch, now: Date = new Date()): Range {
  const custom = customDates(search, now)
  if (custom) return { ...custom, preset: null, days: dayCount(custom) }
  const preset = presetDates(search.range, now) ? search.range : DEFAULT_RANGE
  const dates = presetDates(preset, now)!
  return { ...dates, preset, days: dayCount(dates) }
}

/** The dates a page asks the API for. */
export function rangeToDates(search: RangeSearch, now: Date = new Date()): Dates {
  const { from, to } = resolveRange(search, now)
  return { from, to }
}
