import { barY, defineChart, lineY, ruleY } from '@tanstack/charts'
import { Chart } from '@tanstack/charts/react'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { useMemo } from 'react'
import { useGrouping } from '@/hooks/use-grouping'
import { GROUPING_ADJECTIVES, coverage, formatPeriod, formatTick, groupRatio, groupValues, isPartial, periodsOf } from '@/lib/grouping'

export type ChartUnit = 'count' | 'usd' | 'percent' | 'ratio'

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const cents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const oneDecimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })

/** A value in a tooltip: in full. */
export function formatUnit(value: number, unit: ChartUnit) {
  switch (unit) {
    case 'usd':
      return Math.abs(value) < 100 ? cents.format(value) : `$${whole.format(value)}`
    case 'percent':
      return `${oneDecimal.format(value * 100)}%`
    case 'ratio':
      return oneDecimal.format(value)
    default:
      return whole.format(value)
  }
}

/** A tick on the value axis: compact, so every chart's axis fits the same width. */
function formatAxis(value: number, unit: ChartUnit) {
  if (unit === 'percent') return `${whole.format(value * 100)}%`
  const text = Math.abs(value) < 1000 ? oneDecimal.format(value) : compact.format(value)
  return unit === 'usd' ? `$${text}` : text
}

/**
 * The value axis is this wide on every chart over time, so charts stacked on one page line
 * their days up, like small multiples of one figure.
 */
const AXIS_WIDTH = 52

/** About eight evenly spaced ticks, ending on the latest one. */
function tickKeys(keys: string[]) {
  const step = Math.max(1, Math.ceil(keys.length / 8))
  return keys.filter((_, index) => (keys.length - 1 - index) % step === 0)
}

/**
 * One series over time as bars (flows such as views or downloads) or a line (levels and rates
 * such as MRR or a conversion), one per day, week, month or quarter as the page is grouped. The
 * axis always spans the whole range, so a series that starts late or has gaps still lines up
 * with the charts above and below it.
 *
 * The values come per day and are grouped here: added up (`aggregate: 'sum'`, the default),
 * the latest one (`'last'`, for levels), or for a rate from its two sides (`ratio`), so a
 * week's rate is its totals' rate rather than an average of its days. A week or month the range
 * only reaches into is drawn lighter: its total is of fewer days.
 */
export function DailyChart(props: {
  days: string[]
  /** One value per day, with `aggregate`; or `ratio` for a rate. */
  values?: (number | null)[]
  aggregate?: 'sum' | 'last'
  ratio?: { top: (number | null | undefined)[]; bottom: (number | null | undefined)[] }
  /** What one value is, for the tooltip and screen readers, e.g. "Downloads". */
  label: string
  unit?: ChartUnit
  /** Any CSS colour, usually a stage token such as `var(--views)`. */
  color: string
  kind?: 'bar' | 'line'
  height?: number
}) {
  const { days, label, color } = props
  const unit = props.unit ?? 'count'
  const kind = props.kind ?? 'bar'
  const by = useGrouping()
  const { values, aggregate, ratio } = props

  const periods = useMemo(() => periodsOf(days, by), [days, by])
  const rows = useMemo(() => {
    const grouped = ratio ? groupRatio(periods, ratio.top, ratio.bottom) : groupValues(periods, values ?? [], aggregate)
    return periods.map((period, index) => ({
      key: period.from,
      period,
      value: grouped[index] ?? null,
      // A total over fewer days than its week or month has; levels and rates are not totals.
      short: kind === 'bar' && !ratio && aggregate !== 'last' && isPartial(period),
    }))
  }, [periods, values, aggregate, ratio, kind])

  const definition = useMemo(() => {
    const keys = rows.map((row) => row.key)
    const byKey = new Map(rows.map((row) => [row.key, row.period]))
    const present = rows.filter((row): row is (typeof rows)[number] & { value: number } => row.value !== null)
    const light = `color-mix(in oklab, ${color} 40%, transparent)`
    const mark =
      kind === 'bar'
        ? barY(present, { x: 'key', y: 'value', fill: (row) => (row.short ? light : color), radius: { end: 2 } })
        : lineY(rows, { x: 'key', y: 'value', stroke: color, strokeWidth: 2 })
    return defineChart({
      marks: [mark, ruleY([0])],
      margin: { left: AXIS_WIDTH },
      scales: {
        x: {
          scale: scaleBand<string>()
            .domain(keys)
            .padding(kind === 'bar' ? 0.25 : 1),
          axis: { ticks: { values: tickKeys(keys), format: (key: string) => formatTick(byKey.get(key)!, by, periods) } },
        },
        y: {
          scale: scaleLinear,
          nice: true,
          grid: true,
          axis: { ticks: { format: (value: number) => formatAxis(value, unit) } },
        },
      },
      focus: 'group-x',
      tooltip: {
        use: tooltip,
        content: (points) => {
          const point = points[0]
          const period = point?.datum.period
          const covers = period ? coverage(period) : ''
          return {
            title: period ? `${formatPeriod(period, by)}${covers ? `, ${covers}` : ''}` : '',
            rows: point && point.datum.value !== null ? [{ label, value: formatUnit(point.datum.value, unit), color }] : [],
          }
        },
      },
    })
  }, [rows, periods, by, kind, color, label, unit])

  return (
    <Chart definition={definition} height={props.height ?? 180} initialWidth={1000} ariaLabel={`${GROUPING_ADJECTIVES[by]} ${label.toLowerCase()}`} />
  )
}
