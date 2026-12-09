import { barY, colorLegend, colorLegendItems, defineChart, lineY, ruleY, stack } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { useMemo } from 'react'
import { useGrouping } from '@/hooks/use-grouping'
import { formatCount } from '@/lib/format'
import { GROUPING_ADJECTIVES, coverage, formatPeriod, formatTick, groupValues, isPartial, periodsOf, type Period } from '@/lib/grouping'

/** The value axis is as wide as DailyChart's, so charts on one page line their days up. */
const AXIS_WIDTH = 52

/** About eight evenly spaced ticks, ending on the latest one. */
function tickKeys(keys: string[]) {
  const step = Math.max(1, Math.ceil(keys.length / 8))
  return keys.filter((_, index) => (keys.length - 1 - index) % step === 0)
}

/** Each number of stars, best first as the legend reads; the bars stack from 1 star up. */
const STARS = [
  { key: '5', label: '5 stars', color: 'var(--positive)' },
  { key: '4', label: '4 stars', color: 'color-mix(in oklab, var(--positive) 50%, var(--card))' },
  { key: '3', label: '3 stars', color: 'color-mix(in oklab, var(--muted-foreground) 60%, var(--card))' },
  { key: '2', label: '2 stars', color: 'color-mix(in oklab, var(--negative) 50%, var(--card))' },
  { key: '1', label: '1 star', color: 'var(--negative)' },
] as const

type StarsLabel = (typeof STARS)[number]['label']

/**
 * Written reviews per day (or week, month, quarter) as bars stacked by their stars, red at the
 * baseline to green on top: how many came and how happy they were, in one picture. A period the
 * range only reaches into is drawn lighter, as its total is of fewer days.
 */
export function StarsChart({ days, byStars }: { days: string[]; byStars: Record<'1' | '2' | '3' | '4' | '5', number[]> }) {
  const by = useGrouping()
  const periods = useMemo(() => periodsOf(days, by), [days, by])
  const rows = useMemo(
    () =>
      STARS.flatMap((stars) =>
        groupValues(periods, byStars[stars.key]).flatMap((value, index) =>
          value ? [{ key: periods[index]!.from, period: periods[index]!, stars: stars.label as StarsLabel, reviews: value }] : [],
        ),
      ),
    [periods, byStars],
  )

  const definition = useMemo(() => {
    const keys = periods.map((period) => period.from)
    const byKey = new Map(periods.map((period) => [period.from, period]))
    const bars = (subset: typeof rows, fillOpacity: number) =>
      barY(subset, {
        x: 'key',
        y: 'reviews',
        color: 'stars',
        fillOpacity,
        layout: stack({ order: [...STARS].reverse().map((stars) => stars.label) }),
        ...(periods.length <= 31 ? { stroke: 'var(--card)', strokeWidth: 1 } : {}),
        radius: { end: 2 },
      })
    return defineChart({
      marks: [bars(rows.filter((row) => !isPartial(row.period)), 1), bars(rows.filter((row) => isPartial(row.period)), 0.45), ruleY([0])],
      margin: { left: AXIS_WIDTH },
      scales: {
        x: {
          scale: scaleBand<string>().domain(keys).padding(0.25),
          axis: { ticks: { values: tickKeys(keys), format: (key: string) => formatTick(byKey.get(key)!, by, periods) } },
        },
        y: { scale: scaleLinear, nice: true, grid: true, axis: { ticks: { format: formatCount } } },
      },
      color: {
        domain: STARS.map((stars) => stars.label),
        range: STARS.map((stars) => stars.color),
        legend: colorLegend({
          items: colorLegendItems<StarsLabel>({
            justify: 'start',
            gap: 20,
            indicator: { shape: 'square', width: 10, height: 10, gap: 6 },
            label: { fontSize: 12, fill: 'currentColor' },
          }),
        }),
      },
      focus: 'group-x',
      tooltip: {
        use: tooltip,
        content: (points) => {
          const period = points[0]?.datum.period
          const covers = period ? coverage(period) : ''
          const total = points.reduce((sum, point) => sum + point.datum.reviews, 0)
          const ordered = STARS.flatMap((stars) => points.filter((point) => point.datum.stars === stars.label))
          return {
            title: period ? `${formatPeriod(period, by)}${covers ? `, ${covers}` : ''}` : '',
            rows: [
              ...ordered.map((point) => ({ label: point.datum.stars, value: formatCount(point.datum.reviews), color: point.color })),
              ...(points.length > 1 ? [{ label: 'Reviews', value: formatCount(total) }] : []),
            ],
          }
        },
      },
    })
  }, [rows, periods, by])

  return <Chart definition={definition} height={220} initialWidth={1000} ariaLabel={`${GROUPING_ADJECTIVES[by]} written reviews by stars`} />
}

/**
 * The stores' own greens are too alike for two lines on one chart, so Google Play's line takes
 * the blue. Bars and swatches elsewhere keep the store colours.
 */
const STORES = [
  { key: 'app_store', label: 'App Store', color: 'var(--store-ios)' },
  { key: 'google_play', label: 'Google Play', color: 'var(--views)' },
] as const

type StoreLabel = (typeof STORES)[number]['label']

/**
 * The bottom and top of a rating axis: the readings' own span with a little room, in tenths, so
 * a move of a few hundredths shows. Never past 1 or 5 stars.
 */
function ratingDomain(values: number[]): [number, number] {
  if (values.length === 0) return [1, 5]
  const low = Math.min(...values)
  const high = Math.max(...values)
  const room = Math.max(0.05, (high - low) * 0.2)
  return [Math.max(1, Math.floor((low - room) * 10) / 10), Math.min(5, Math.ceil((high + room) * 10) / 10)]
}

/**
 * Each store's rating (every rating, with or without text) on one chart, the axis fitted to the
 * readings rather than running from 0, so a move of a few hundredths of a star is visible. A
 * week or month shows its last reading.
 */
export function RatingChart({ days, ratings }: { days: string[]; ratings: { app_store?: (number | null)[]; google_play?: (number | null)[] } }) {
  const by = useGrouping()
  const periods = useMemo(() => periodsOf(days, by), [days, by])
  const rows = useMemo(
    () =>
      STORES.flatMap((store) => {
        const values = ratings[store.key]
        if (!values?.some((value) => value !== null)) return []
        return groupValues(periods, values, 'last').map((value, index) => ({
          key: periods[index]!.from,
          period: periods[index]!,
          store: store.label as StoreLabel,
          rating: value,
        }))
      }),
    [periods, ratings],
  )
  const shown = useMemo(() => STORES.filter((store) => rows.some((row) => row.store === store.label)), [rows])

  const definition = useMemo(() => {
    const keys = periods.map((period) => period.from)
    const byKey = new Map(periods.map((period) => [period.from, period]))
    const domain = ratingDomain(rows.flatMap((row) => (row.rating === null ? [] : [row.rating])))
    return defineChart({
      marks: [lineY(rows, { x: 'key', y: 'rating', color: 'store', strokeWidth: 2 })],
      margin: { left: AXIS_WIDTH },
      scales: {
        x: {
          scale: scaleBand<string>().domain(keys).padding(1),
          axis: { ticks: { values: tickKeys(keys), format: (key: string) => formatTick(byKey.get(key)!, by, periods) } },
        },
        y: {
          scale: scaleLinear().domain(domain),
          grid: true,
          axis: { ticks: { format: (value: number) => value.toFixed(domain[1] - domain[0] <= 0.5 ? 2 : 1) } },
        },
      },
      color: {
        domain: shown.map((store) => store.label),
        range: shown.map((store) => store.color),
        legend:
          shown.length > 1
            ? colorLegend({
                items: colorLegendItems<StoreLabel>({
                  justify: 'start',
                  gap: 20,
                  indicator: { shape: 'square', width: 10, height: 10, gap: 6 },
                  label: { fontSize: 12, fill: 'currentColor' },
                }),
              })
            : undefined,
      },
      focus: 'group-x',
      tooltip: {
        use: tooltip,
        content: (points) => {
          const period = points[0]?.datum.period as Period | undefined
          return {
            title: period ? formatPeriod(period, by) : '',
            rows: points.flatMap((point) =>
              point.datum.rating === null ? [] : [{ label: point.datum.store, value: point.datum.rating.toFixed(2), color: point.color }],
            ),
          }
        },
      },
    })
  }, [rows, periods, by, shown])

  return <Chart definition={definition} height={200} initialWidth={1000} ariaLabel={`${GROUPING_ADJECTIVES[by]} store rating`} />
}
