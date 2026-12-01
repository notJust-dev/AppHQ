import { barY, colorLegend, colorLegendItems, defineChart, ruleY, stack } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { useMemo } from 'react'
import { useGrouping } from '@/hooks/use-grouping'
import { formatCount, formatDay } from '@/lib/format'
import { GROUPING_ADJECTIVES, coverage, formatPeriod, formatTick, groupValues, isPartial, periodsOf, type Period } from '@/lib/grouping'
import type { Timeline } from '@/lib/queries'
import { Panel } from '@/components/Panel'

/** The stores, in stack order from the baseline up; the order also fixes their colours. */
const STORES = [
  { source: 'app_store', label: 'App Store' },
  { source: 'google_play', label: 'Google Play' },
] as const

type StoreLabel = (typeof STORES)[number]['label']

interface StoreDay {
  /** The day, or the first day of the week, month or quarter. */
  day: string
  period: Period
  store: StoreLabel
  downloads: number
}

/**
 * Each day's (or week's, month's, quarter's) downloads split by store, as stacked bars. Days
 * after the last one every store has reported are left out, as in the timeline's totals: Google
 * Play posts days later, and a bar without it would look like a drop. A week or month the range
 * only reaches into is drawn lighter, as its total is of fewer days.
 */
export function DownloadsByStore({ timeline }: { timeline: Timeline }) {
  const downloads = timeline.series.find((series) => series.key === 'downloads')
  const through = downloads?.completeThrough ?? null
  const by = useGrouping()

  const { rows, periods } = useMemo(() => {
    const days = timeline.days.filter((day) => through === null || day <= through)
    const periods = periodsOf(days, by)
    const result: StoreDay[] = []
    if (!downloads) return { rows: result, periods }
    for (const store of STORES) {
      const values = downloads.sources.find((part) => part.source === store.source)?.values ?? []
      groupValues(periods, values).forEach((value, index) => {
        const period = periods[index]
        if (value !== null && period) result.push({ day: period.from, period, store: store.label, downloads: value })
      })
    }
    return { rows: result, periods }
  }, [downloads, timeline.days, through, by])

  // About eight evenly spaced dates, ending on the latest one shown.
  const tickDays = useMemo(() => {
    const days = periods.filter((period) => rows.some((row) => row.day === period.from)).map((period) => period.from)
    const step = Math.max(1, Math.ceil(days.length / 8))
    return days.filter((_, index) => (days.length - 1 - index) % step === 0)
  }, [rows, periods])

  const definition = useMemo(() => {
    const byDay = new Map(periods.map((period) => [period.from, period]))
    // Full periods and those the range only reaches into, the second drawn lighter. They never
    // share a bar, so each keeps its own stack.
    const bars = (subset: StoreDay[], fillOpacity: number) =>
      barY(subset, {
        x: 'day',
        y: 'downloads',
        color: 'store',
        fillOpacity,
        layout: stack({ order: STORES.map((store) => store.label) }),
        // A hairline of the panel colour between stacked segments keeps them apart. With
        // more than a month of bars they are too thin for it; the two greens, checked
        // against each other, still tell the stores apart.
        ...(tickDays.length > 0 && new Set(rows.map((row) => row.day)).size <= 31
          ? { stroke: 'var(--card)', strokeWidth: 1 }
          : {}),
        radius: { end: 2 },
      })
    return defineChart({
      marks: [
        bars(rows.filter((row) => !isPartial(row.period)), 1),
        bars(rows.filter((row) => isPartial(row.period)), 0.45),
        ruleY([0]),
      ],
      scales: {
        x: {
          scale: () => scaleBand<string>().padding(0.25),
          axis: { ticks: { values: tickDays, format: (day: string) => formatTick(byDay.get(day)!, by, periods) } },
        },
        y: {
          scale: scaleLinear,
          nice: true,
          grid: true,
          axis: { ticks: { format: formatCount } },
        },
      },
      color: {
        domain: STORES.map((store) => store.label),
        legend: colorLegend({
          items: colorLegendItems<StoreLabel>({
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
          const total = points.reduce((sum, point) => sum + point.datum.downloads, 0)
          const period = points[0]?.datum.period
          const covers = period ? coverage(period) : ''
          return {
            title: period ? `${formatPeriod(period, by)}${covers ? `, ${covers}` : ''}` : '',
            rows: [
              ...points.map((point) => ({
                label: point.datum.store,
                value: formatCount(point.datum.downloads),
                color: point.color,
              })),
              ...(points.length > 1 ? [{ label: 'Total', value: formatCount(total) }] : []),
            ],
          }
        },
      },
    })
  }, [rows, periods, tickDays, by])

  if (rows.length === 0) return null

  const totals = STORES.map((store) => ({
    ...store,
    total: rows.filter((row) => row.store === store.label).reduce((sum, row) => sum + row.downloads, 0),
    reported: rows.some((row) => row.store === store.label),
  }))
  const reporting = totals.filter((store) => store.reported)

  return (
    <Panel
      title="Downloads by store"
      description={
        reporting.length > 1
          ? `${totals.map((store) => `${formatCount(store.total)} from ${store.label === 'App Store' ? 'the App Store' : 'Google Play'}`).join(', ')}${through ? `, through ${formatDay(through)}; Google Play reports days later` : ''}.`
          : `Only ${reporting[0]?.label === 'App Store' ? 'the App Store' : 'Google Play'} reports downloads for this app.`
      }
    >
      <Chart
        definition={definition}
        height={260}
        initialWidth={1000}
        className="store-chart"
        ariaLabel={`${GROUPING_ADJECTIVES[by]} downloads by store`}
      />
    </Panel>
  )
}
