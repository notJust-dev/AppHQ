import type { Headline, Recap } from '@/lib/recap'

/**
 * An invented recap for tests and for looking at the cards: November 2026, four made-up apps,
 * every number made up.
 */

const DAYS = Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`)

/** A month of daily values that wander around `level`, the same every time. */
export function wave(level: number, spread = 0.15, trend = 0): number[] {
  return DAYS.map((_, index) => Math.round(level * (1 + spread * Math.sin(index * 1.7) * Math.cos(index * 0.6) + (trend * index) / 30)))
}

type HeadlineInput = Pick<Headline, 'key' | 'label' | 'unit' | 'aggregate'> & {
  value: number | null
  previous?: number | null
  daily?: (number | null)[]
}

export function headline({ value, previous, daily, ...rest }: HeadlineInput): Headline {
  return {
    ...rest,
    value,
    comparable: value !== null && previous != null,
    compare:
      value !== null && previous != null ? { current: value, previous, through: '2026-11-30', previousThrough: '2026-10-31' } : null,
    through: value === null ? null : '2026-11-30',
    daily: daily ?? DAYS.map(() => null),
  }
}

export const HEADLINES = {
  mrr: (value: number | null, previous?: number | null) =>
    headline({ key: 'mrr', label: 'MRR', unit: 'usd', aggregate: 'last', value, previous, daily: value === null ? undefined : wave(value * 0.95, 0.01, 0.06) }),
  revenue: (value: number | null, previous?: number | null) =>
    headline({ key: 'revenue', label: 'Revenue', unit: 'usd', aggregate: 'sum', value, previous, daily: value === null ? undefined : wave(value / 30, 0.25) }),
  downloads: (value: number | null, previous?: number | null) =>
    headline({ key: 'downloads', label: 'Downloads', unit: 'count', aggregate: 'sum', value, previous, daily: value === null ? undefined : wave(value / 30, 0.2, 0.1) }),
  socialViews: (value: number | null, previous?: number | null) =>
    headline({ key: 'socialViews', label: 'Social views', unit: 'count', aggregate: 'sum', value, previous, daily: value === null ? undefined : wave(value / 30, 0.5, -0.1) }),
  activeSubs: (value: number | null, previous?: number | null) =>
    headline({ key: 'activeSubs', label: 'Active subscriptions', unit: 'count', aggregate: 'last', value, previous, daily: value === null ? undefined : wave(value, 0.02) }),
  trials: (value: number | null, previous?: number | null) =>
    headline({ key: 'trials', label: 'Trials started', unit: 'count', aggregate: 'sum', value, previous, daily: value === null ? undefined : wave(value / 30, 0.2) }),
  newCustomers: (value: number | null, previous?: number | null) =>
    headline({ key: 'newCustomers', label: 'New customers', unit: 'count', aggregate: 'sum', value, previous, daily: value === null ? undefined : wave(value / 30, 0.2) }),
}

/** Colours in another order than they are listed, so a test can tell an app's own from its place. */
const COLORS = ['purple', 'teal', 'red', 'yellow', 'blue', 'green', 'pink', 'brown'] as const

const app = (name: string, revenue: number, index: number) => ({
  app: { id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name, kind: 'app', color: COLORS[(index - 1) % COLORS.length]! },
  revenue,
})

const MONTHS = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']
const MONTHLY_REVENUE = [4210, 4480, 4390, 5080, 5730, 5560, 6310, 7020, 7310, 7720, 7908, 8620]

/** A full recap, with something for every card to show. Pass parts to change. */
export function recapFixture(overrides: Partial<Recap> = {}): Recap {
  return {
    month: '2026-11',
    previousMonth: '2026-10',
    range: { from: '2026-11-01', to: '2026-11-30' },
    covers: { from: '2026-11-01', to: '2026-11-30' },
    status: { final: true, running: false, waitingFor: [], finalBy: null },
    days: DAYS,
    headlines: [
      HEADLINES.mrr(8440, 7962),
      HEADLINES.revenue(8620, 7908),
      HEADLINES.downloads(24180, 21210),
      HEADLINES.socialViews(612000, 665217),
      HEADLINES.activeSubs(1210, 1150),
      HEADLINES.trials(2140, 1980),
      HEADLINES.newCustomers(830, 790),
    ],
    appRevenue: [app('Habitloop', 4460, 1), app('Trailmate', 2510, 2), app('Dishcraft', 1180, 3), app('Quillnote', 470, 4)],
    funnel: { socialViews: 612000, downloads: 24180, trials: 2140, trialsConverted: 790, trialsRunning: 120 },
    months: MONTHS.map((month, index) => ({ month, revenue: MONTHLY_REVENUE[index] ?? 0 })),
    bestMonth: true,
    ...overrides,
  }
}

/** Revenue per app for invented apps, most first. */
export const appsEarning = (entries: [string, number][]): Recap['appRevenue'] => entries.map(([name, revenue], index) => app(name, revenue, index + 1))
