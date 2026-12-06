import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'
import { Delta } from '@/components/Delta'
import { SourceLogo } from '@/components/SourceLogo'
import { useGrouping } from '@/hooks/use-grouping'
import { change, formatCount, formatDay, formatTick, formatValue } from '@/lib/format'
import {
  GROUPING_ADJECTIVES,
  GROUPING_LABELS,
  coverage,
  formatPeriod,
  formatTick as formatPeriodTick,
  groupValues,
  isPartial,
  periodsOf,
  type Grouping,
  type Period,
} from '@/lib/grouping'
import { liftSentence } from '@/lib/lift'
import type { Post, Timeline as TimelineData } from '@/lib/queries'
import { niceScale, rangeScale, tickIndexes } from '@/lib/scale'
import { sourceLabel } from '@/lib/sources'

type Series = TimelineData['series'][number]
type Values = Series['values']

/** The posts that went up on one day (or week, month, quarter) of the range. */
interface PostDay {
  index: number
  /** The period's first day in the range, which keys it. */
  day: string
  /** The period as people read it: "Oct 6", or "Oct 6 – 12" for a week. */
  label: string
  posts: Post[]
  views: number
}

/** The days a selected post's lift is measured over: its own day and the two after. */
interface Band {
  from: number
  to: number
}

const LIFT_DAYS = 3

/** A post square's side in pixels, when the days are far enough apart for it. */
const SQUARE = 18

function groupByPeriod(posts: Post[], days: string[], periods: Period[], by: Grouping): PostDay[] {
  const periodOfDay = new Map<string, number>()
  periods.forEach((period, index) => {
    for (let day = period.first; day <= period.last; day++) periodOfDay.set(days[day] ?? '', index)
  })
  const groups = new Map<number, PostDay>()
  for (const post of posts) {
    const index = periodOfDay.get(post.publishedAt.slice(0, 10))
    const period = periods[index ?? -1]
    if (index === undefined || !period) continue
    const group = groups.get(index) ?? { index, day: period.from, label: formatPeriod(period, by), posts: [], views: 0 }
    group.posts.push(post)
    group.views += post.views
    groups.set(index, group)
  }
  return [...groups.values()].sort((a, b) => a.index - b.index)
}

/**
 * A row's daily numbers put together by period: totals for flows, the latest value for levels,
 * each source's too. A period past the day every source has reported is not a total yet; its
 * values go to `partial`, which as for days starts at the period holding that day, so the
 * dashed line carries on from where the full one ends.
 */
function groupSeries(series: Series, periods: Period[]): Series {
  const late = series.completeThrough ?? null
  const daily = series.partial ?? []
  const grouped = groupValues(periods, series.values, series.aggregate)
  const soFar = groupValues(
    periods,
    series.values.map((value, index) => value ?? daily[index] ?? null),
    series.aggregate,
  )
  const values = grouped.map((value, index) => (late !== null && (periods[index]?.to ?? '') > late ? null : value))
  const partial = soFar.map((value, index) => (late !== null && (periods[index]?.to ?? '') >= late ? value : null))
  // A total over a week or month the range only reaches into is of fewer days, and would read
  // as a fall; it is drawn dashed too, joined to its full neighbour. Levels are not totals.
  if (series.aggregate === 'sum') {
    const short = periods.map(isPartial)
    periods.forEach((_, index) => {
      if (short[index]) {
        partial[index] = partial[index] ?? values[index] ?? null
        values[index] = null
      } else if (short[index - 1] || short[index + 1]) {
        partial[index] = partial[index] ?? values[index] ?? null
      }
    })
  }
  return {
    ...series,
    values,
    partial,
    sources: series.sources.map((part) => ({ ...part, values: groupValues(periods, part.values, series.aggregate) })),
  }
}

/**
 * One app's funnel, one row per step on a shared date axis. Each row has its own scale (the
 * steps are counted in different units and differ by orders of magnitude), and one crosshair
 * reads the same day across every row, which is how a spike in views is compared with what
 * downloads and revenue did around it.
 */

const STAGE = {
  views: { stroke: 'var(--views)', swatch: 'bg-views' },
  downloads: { stroke: 'var(--downloads)', swatch: 'bg-downloads' },
  revenue: { stroke: 'var(--revenue)', swatch: 'bg-revenue' },
} as const

/** Where each row's numbers come from, for a row whose sources have sent nothing at all. */
const WHERE_FROM: Record<string, string> = {
  socialViews: 'Comes from TikTok, Instagram, Facebook and YouTube. Link an account in Settings.',
  downloads: 'Comes from the App Store and Google Play. Link an iOS or Android app in Settings.',
  trials: 'Comes from RevenueCat. Link a project in Settings.',
  revenue: 'Comes from RevenueCat. Link a project in Settings.',
  mrr: 'Comes from RevenueCat. Link a project in Settings.',
}

/**
 * Why a row is empty. If one of its sources reported other rows for this app, the source is
 * connected and simply had nothing for this one in the range; otherwise it is not connected.
 */
function emptyReason(
  series: Series,
  reporting: ReadonlySet<string>,
  connected: ReadonlySet<string>,
): string {
  // `from` can be missing for a moment during a deploy, when the dashboard is newer than the API.
  const from = series.from ?? []
  const reported = from.filter((source) => reporting.has(source))
  if (reported.length > 0) return `${reported.map(sourceLabel).join(' and ')} reported none in this range.`
  const linked = from.filter((source) => connected.has(source))
  if (linked.includes('tiktok')) {
    return 'TikTok is connected, with no views in this range yet. Videos posted before connecting count on the day they went up.'
  }
  if (linked.length > 0) return `${linked.map(sourceLabel).join(' and ')} connected, with nothing reported in this range yet.`
  return WHERE_FROM[series.key] ?? 'Not connected yet.'
}

// The plot is drawn in a fixed coordinate space and stretched to fit, with strokes that do not
// scale; text and dots are HTML positioned in percent, so nothing is distorted.
const VIEW_W = 1000
const VIEW_H = 100

/** Plot margins, shared by every row and the date axis so the days line up. The left one holds the y-axis labels. */
const PLOT_INSET = 'mr-6 ml-16'

const lastIndexOf = (values: Values) => values.findLastIndex((value) => value !== null)

export function Timeline({
  days,
  series,
  posts = [],
  connected = new Set(),
  tiktokDailyFrom = null,
}: {
  days: string[]
  series: Series[]
  /** Posts published in the range, shown as markers above the rows. */
  posts?: Post[]
  /** Providers with an account connected to this app, so an empty row can say why it is empty. */
  connected?: ReadonlySet<string>
  /** The first day TikTok views are daily; before it they sit on each video's post day. */
  tiktokDailyFrom?: string | null
}) {
  // Grouped by week, month or quarter, the rows and the table are of periods instead of days.
  const by = useGrouping()
  const periods = useMemo(() => periodsOf(days, by), [days, by])
  const rows = useMemo(() => (by === 'day' ? series : series.map((entry) => groupSeries(entry, periods))), [series, periods, by])
  const [active, setActive] = useState<number | null>(null)
  const [showTable, setShowTable] = useState(false)
  // Kept as a day rather than an index, so a different range cannot point it at another day.
  const [selectedDay, setSelectedDay] = useState<string | null>(null)
  const count = periods.length
  const percent = (index: number) => (count <= 1 ? 50 : (index / (count - 1)) * 100)

  const postDays = groupByPeriod(posts, days, periods, by)
  const selected = postDays.find((group) => group.day === selectedDay) ?? null
  // A post's lift is over days; grouped into weeks or months, there is no band to shade.
  const band: Band | null =
    selected && by === 'day'
      ? { from: selected.index, to: Math.min(selected.index + LIFT_DAYS - 1, count - 1) }
      : null
  const nameOf = (index: number) => {
    const period = periods[index]
    if (!period) return ''
    const covers = by === 'day' ? '' : coverage(period)
    return `${formatPeriod(period, by)}${covers ? ` (${covers})` : ''}`
  }

  const pointAt = (event: PointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = (event.clientX - rect.left) / rect.width
    setActive(Math.min(count - 1, Math.max(0, Math.round(ratio * (count - 1)))))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const last = count - 1
    const current = active ?? last
    const next =
      event.key === 'ArrowLeft'
        ? Math.max(0, current - 1)
        : event.key === 'ArrowRight'
          ? Math.min(last, current + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : undefined
    if (event.key === 'Escape') setActive(null)
    if (next === undefined) return
    event.preventDefault()
    setActive(next)
  }

  const withData = rows.filter((entry) => entry.sources.length > 0)
  const reporting = new Set(withData.flatMap((entry) => entry.sources.map((part) => part.source)))
  const readout =
    active === null
      ? ''
      : `${nameOf(active)}. ${withData
          .map((entry) => {
            const value = entry.values[active] ?? null
            const soFar = entry.partial?.[active] ?? null
            if (value === null && soFar !== null) return `${entry.label}: ${formatValue(soFar, entry.unit)} so far`
            return `${entry.label}: ${value === null ? 'no data' : formatValue(value, entry.unit)}`
          })
          .join('. ')}.`

  return (
    <figure>
      <div
        role="group"
        tabIndex={0}
        aria-label={`${GROUPING_ADJECTIVES[by]} funnel. Use the left and right arrow keys to read one ${by} across every row.`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((current) => current ?? count - 1)}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10 outline-offset-4 *:last:border-b-0"
      >
        <DateAxis periods={periods} by={by} percent={percent} active={active} label={active === null ? '' : nameOf(active)} />
        {postDays.length > 0 && (
          <PostsLane
            groups={postDays}
            active={active}
            band={band}
            selectedDay={selected?.day ?? null}
            percent={percent}
            onPoint={pointAt}
            onFocusDay={setActive}
            onSelect={(day) => setSelectedDay((current) => (current === day ? null : day))}
          />
        )}
        {rows.map((entry) => (
          <Track
            key={entry.key}
            series={entry}
            periods={periods}
            by={by}
            nameOf={nameOf}
            totalDays={days.length}
            active={active}
            band={band}
            percent={percent}
            onPoint={pointAt}
            reporting={reporting}
            connected={connected}
            dailyFrom={
              entry.key === 'socialViews' && entry.sources.some((source) => source.source === 'tiktok')
                ? tiktokDailyFrom
                : null
            }
          />
        ))}
      </div>

      <div aria-live="polite" className="sr-only">
        {readout}
      </div>

      {selected && <PostDetail group={selected} withLift={by === 'day'} onClose={() => setSelectedDay(null)} />}

      {/* How to read the chart is in its own label, for the keyboard and screen readers. */}
      <figcaption className="mt-3 flex justify-end text-sm">
        <button
          type="button"
          onClick={() => setShowTable((shown) => !shown)}
          aria-expanded={showTable}
          className="cursor-pointer font-medium text-foreground underline underline-offset-4"
        >
          {showTable ? 'Hide the numbers' : 'Show the numbers as a table'}
        </button>
      </figcaption>

      {showTable && <TimelineTable periods={periods} by={by} series={withData} />}
    </figure>
  )
}

/**
 * One small square per day (or week, month, quarter) with posts, holding how many went up.
 * Hovering or focusing a square shows its posts; selecting it shades the days its download lift
 * covers in every row.
 *
 * Squares shrink to fit when the days are close together, and drop the number once it no longer
 * fits. The pointer picks the nearest square rather than whichever was drawn last. The squares
 * are still buttons, for the keyboard and screen readers.
 */
function PostsLane(props: {
  groups: PostDay[]
  active: number | null
  band: Band | null
  selectedDay: string | null
  percent: (index: number) => number
  onPoint: (event: PointerEvent<HTMLElement>) => void
  onFocusDay: (index: number) => void
  onSelect: (day: string) => void
}) {
  const { groups, percent } = props
  const laneRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const lane = laneRef.current
    if (!lane) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0))
    observer.observe(lane)
    return () => observer.disconnect()
  }, [])
  // The distance between neighbouring days on screen; a square never gets wider than that.
  const gap = ((percent(1) - percent(0)) / 100) * width
  const size = width === 0 || gap <= 0 ? SQUARE : Math.max(8, Math.min(SQUARE, gap - 2))
  const showCount = size >= 14
  // The tooltip describes the marker nearest the pointer, or else the focused one. They are
  // kept apart so moving the mouse never takes the tooltip away from keyboard focus.
  const [hoverDay, setHoverDay] = useState<string | null>(null)
  const [focusDay, setFocusDay] = useState<string | null>(null)
  const tip = groups.find((group) => group.day === (hoverDay ?? focusDay)) ?? null

  /** The marker nearest to `clientX`, when one is within reach of it. */
  const nearest = (plot: HTMLElement, clientX: number): PostDay | null => {
    const rect = plot.getBoundingClientRect()
    const x = clientX - rect.left
    let best: PostDay | null = null
    let bestDistance = Number.POSITIVE_INFINITY
    for (const group of groups) {
      const distance = Math.abs((percent(group.index) / 100) * rect.width - x)
      if (distance < bestDistance) {
        best = group
        bestDistance = distance
      }
    }
    return best && bestDistance <= Math.max(12, size / 2 + 6) ? best : null
  }
  const track = (event: PointerEvent<HTMLElement>) => {
    props.onPoint(event)
    setHoverDay(nearest(event.currentTarget, event.clientX)?.day ?? null)
  }
  const tipLeft = tip ? percent(tip.index) : 0
  // Near the edges the tooltip hangs inwards, so it is never cut off.
  const tipAlign = tipLeft < 20 ? '' : tipLeft > 80 ? '-translate-x-full' : '-translate-x-1/2'

  return (
    <div className="border-b border-border md:grid md:grid-cols-[13rem_1fr]">
      <div className="px-6 pt-3 md:flex md:items-center md:py-3">
        <p className="flex items-center gap-2 text-sm font-medium">
          <span className="size-2.5 rounded-[3px] border border-border bg-muted" aria-hidden="true" />
          Posts
        </p>
      </div>
      <div
        ref={laneRef}
        onPointerMove={track}
        onPointerDown={track}
        onPointerLeave={() => setHoverDay(null)}
        onClick={(event) => {
          const group = nearest(event.currentTarget, event.clientX)
          if (group) props.onSelect(group.day)
        }}
        className={`relative mt-1 mb-2 h-7 touch-pan-y md:my-2 ${PLOT_INSET} ${tip ? 'cursor-pointer' : ''}`}
      >
        <BandShade band={props.band} percent={percent} />
        {props.active !== null && (
          <span
            className="pointer-events-none absolute inset-y-0 w-px bg-foreground/40"
            style={{ left: `${percent(props.active)}%` }}
            aria-hidden="true"
          />
        )}
        {groups.map((group) => {
          const left = percent(group.index)
          const isSelected = group.day === props.selectedDay
          const first = group.posts[0]
          const label =
            `${group.label}: ` +
            (group.posts.length === 1
              ? `${sourceLabel(first?.platform ?? '')} post, ${formatCount(group.views)} views`
              : `${group.posts.length} posts, ${formatCount(group.views)} views`)

          return (
            <button
              key={group.day}
              type="button"
              aria-label={label}
              aria-pressed={isSelected}
              aria-controls={isSelected ? 'post-detail' : undefined}
              onClick={(event) => {
                // Only the keyboard reaches here (the pointer goes to the lane); keep the lane
                // from handling the same click again.
                event.stopPropagation()
                props.onSelect(group.day)
              }}
              onFocus={(event: FocusEvent<HTMLButtonElement>) => {
                // The chart's own focus handler would move the crosshair to the last day.
                event.stopPropagation()
                props.onFocusDay(group.index)
                setFocusDay(group.day)
              }}
              onBlur={() => setFocusDay(null)}
              className="pointer-events-none absolute top-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-md outline-offset-2"
              style={{ left: `${left}%`, width: Math.max(24, size + 8), height: Math.max(24, size + 8) }}
            >
              <span
                className={`figures grid place-items-center rounded-[4px] border text-[10px] leading-none font-semibold ring-2 transition ${
                  // Quiet grey markers by default; the views colour once pointed at, focused or
                  // selected.
                  isSelected || tip?.day === group.day
                    ? 'border-views bg-views text-white'
                    : 'border-border bg-muted text-muted-foreground'
                } ${isSelected ? 'ring-foreground' : 'ring-card'} ${tip?.day === group.day ? 'scale-110' : ''} ${
                  group.posts.length > 9 && showCount ? 'px-[3px]' : ''
                }`}
                style={{ minWidth: size, height: size }}
                aria-hidden="true"
              >
                {showCount ? group.posts.length : null}
              </span>
            </button>
          )
        })}

        {tip && (
          <span
            className={`pointer-events-none absolute top-full z-20 mt-1 w-60 rounded-lg bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10 ${tipAlign}`}
            style={{ left: `${tipLeft}%` }}
            aria-hidden="true"
          >
            <span className="figures block font-semibold text-foreground">
              {formatCount(tip.views)} views
            </span>
            <span className="block text-muted-foreground">
              {tip.label}
              {tip.posts.length > 1
                ? `, ${tip.posts.length} posts`
                : `, ${sourceLabel(tip.posts[0]?.platform ?? '')}`}
            </span>
            {tip.posts[0]?.caption && (
              <span data-private="" className="mt-1 line-clamp-2 block text-foreground">
                {tip.posts[0].caption}
              </span>
            )}
          </span>
        )}
      </div>
    </div>
  )
}

/** The lift window, shaded behind a row's plot. */
function BandShade({ band, percent }: { band: Band | null; percent: (index: number) => number }) {
  if (!band) return null
  const left = percent(band.from)
  return (
    <span
      className="pointer-events-none absolute inset-y-0 border-l border-views bg-views/10"
      style={{ left: `${left}%`, width: `max(2px, ${percent(band.to) - left}%)` }}
      aria-hidden="true"
    />
  )
}

/** The selected day's posts, their totals, and the download lift around them. */
function PostDetail({ group, withLift, onClose }: { group: PostDay; withLift: boolean; onClose: () => void }) {
  const lift = withLift ? group.posts[0]?.downloadLift : undefined
  // Grouped by week or month, a period's posts went up on different days; each says its own.
  const several = !withLift
  return (
    <section
      id="post-detail"
      aria-label={`Posts ${several ? 'in' : 'on'} ${group.label}`}
      className="mt-4 rounded-xl bg-card ring-1 ring-foreground/10 px-6 py-5"
    >
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          Posted {several ? 'in ' : ''}
          {group.label}
          {group.posts.length > 1 && `, ${group.posts.length} posts`}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="cursor-pointer text-sm font-medium text-foreground underline underline-offset-4"
        >
          Close
        </button>
      </div>
      <ul className="mt-2 space-y-3">
        {group.posts.map((post) => (
          <li key={post.id}>
            <p data-private="" className="font-medium">
              {post.url ? (
                <a
                  href={post.url}
                  target="_blank"
                  rel="noreferrer"
                  className="underline decoration-border underline-offset-4 hover:decoration-foreground"
                >
                  {post.caption || 'Untitled post'}
                </a>
              ) : (
                post.caption || 'Untitled post'
              )}
            </p>
            <p className="figures mt-1 text-sm text-muted-foreground">
              <SourceLogo source={post.platform} className="mr-1.5" />
              {several && `${formatDay(post.publishedAt.slice(0, 10))} · `}
              {formatCount(post.views)} views ·{' '}
              {formatCount(post.likes)} likes · {formatCount(post.comments)} comments ·{' '}
              {formatCount(post.shares)} shares
            </p>
          </li>
        ))}
      </ul>
      {lift && (
        <p className="mt-4 border-t border-border pt-4 text-sm">
          <span className="font-medium">Download lift. </span>
          {liftSentence(lift, group.day)}{' '}
          <span className="text-muted-foreground">
            Lift is measured against a baseline; it does not prove the post caused it.
          </span>
        </p>
      )}
    </section>
  )
}

function Track(props: {
  series: Series
  periods: Period[]
  by: Grouping
  /** A period's name, with how much of it the range covers when that is not all of it. */
  nameOf: (index: number) => string
  /** How many days the range has, for "Total over 28 days". */
  totalDays: number
  active: number | null
  band: Band | null
  percent: (index: number) => number
  onPoint: (event: PointerEvent<HTMLElement>) => void
  /** Sources that reported anything for this app in the range. */
  reporting: ReadonlySet<string>
  connected: ReadonlySet<string>
  /**
   * For social views: the first day TikTok's numbers are daily. Before it they are each video's
   * views on its post day, which the row says, with a line where daily views begin.
   */
  dailyFrom?: string | null
}) {
  const { series, periods, active, percent, nameOf } = props
  const first = periods[0]?.from
  const dailyFrom = props.dailyFrom && first !== undefined && first < props.dailyFrom ? props.dailyFrom : null
  const dailyFromIndex = dailyFrom ? periods.findIndex((period) => period.to >= dailyFrom) : -1
  const stage = STAGE[series.stage]
  const empty = series.sources.length === 0

  // Stores report with different delays; the total stops where the slowest one has got to, and
  // `partial` carries on, dashed, with what the others have sent so far.
  // `?? null` and `?? []` cover a dashboard briefly newer than the API during a deploy.
  const completeThrough = series.completeThrough ?? null
  const partial: Values = series.partial ?? []
  const waiting = (series.waitingFor ?? []).map(sourceLabel).join(' and ')
  const isPartial = (index: number) => completeThrough !== null && (periods[index]?.to ?? '') > completeThrough
  /** The value drawn on a day: the total, or past the cut-off what has come in so far. */
  const valueAt = (index: number) =>
    isPartial(index) ? (partial[index] ?? null) : (series.values[index] ?? partial[index] ?? null)

  const present = [...series.values, ...partial].filter((value): value is number => value !== null)
  // A level such as MRR is read by how it changed, so its axis fits its values; a daily total
  // keeps 0 at the bottom, where the height of each day is the amount.
  const fitted = series.aggregate === 'last' && present.length > 0
  const integer = series.unit === 'count'
  const scale = fitted
    ? rangeScale(Math.min(...present), Math.max(...present), { integer })
    : { min: Math.min(0, ...present), ...niceScale(Math.max(0, ...present), { integer }) }
  const low = scale.min
  const fadeId = `fade-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`
  const y = (value: number) => VIEW_H - ((value - low) / (scale.max - low)) * VIEW_H
  const yPercent = (value: number) => (y(value) / VIEW_H) * 100

  const lastIndex = lastIndexOf(series.values)
  const shownIndex = active ?? (lastIndex >= 0 ? lastIndex : null)
  const shownValue = shownIndex === null ? null : valueAt(shownIndex)
  const shownPartial = shownIndex !== null && isPartial(shownIndex)
  // The left side keeps the range's numbers while a day is pointed at; the day's value is
  // labelled beside its dot instead, where the eye already is.
  const headline = series.summary

  // A level's first and last value in the range, for how far it moved.
  const firstIndex = series.values.findIndex((value) => value !== null)
  const firstValue = series.values[firstIndex] ?? null
  const lastValue = series.values[lastIndex] ?? null
  // Against the period before, beside the total. A level compares its latest value with where
  // the range began, which is where the period before ended. Nothing to compare, no badge.
  // `?? null` covers a dashboard briefly newer than the API during a deploy.
  const previous = series.previous ?? null
  const comparison =
    series.aggregate === 'last'
        ? firstValue !== null && lastValue !== null && lastIndex > firstIndex
          ? change(lastValue, firstValue)
          : null
        : series.summary !== null && previous !== null
          ? change(series.summary, previous)
          : null

  const caption =
    series.aggregate === 'last' && lastIndex >= 0
      ? `Latest, ${nameOf(lastIndex)}`
      : completeThrough !== null
        ? `Total through ${formatDay(completeThrough)}, waiting for ${waiting}`
        : `Total over ${props.totalDays} days`

  // The day pointed at, labelled beside its dot: lighter for a day still waiting on a source,
  // a dash for a day with nothing. The date itself is named once, on the date axis.
  const pointed = active === null ? null : valueAt(active)
  const pointedLabel =
    active === null
      ? null
      : pointed === null
        ? isPartial(active)
          ? 'Waiting'
          : '–'
        : `${isPartial(active) ? 'so far ' : ''}${formatValue(pointed, series.unit)}`
  const pointedLeft = active === null ? 0 : percent(active)

  return (
    <div className="border-b border-border md:grid md:grid-cols-[13rem_1fr]">
      <div className="px-6 pt-4 md:py-4">
        <p className="flex items-center gap-2 text-sm font-medium">
          <span className={`size-2.5 rounded-[3px] ${stage.swatch}`} aria-hidden="true" />
          {series.label}
        </p>
        {empty ? (
          <p className="mt-1 text-sm text-muted-foreground">No data yet</p>
        ) : (
          <>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="figures text-2xl font-semibold tracking-tight">
                {headline === null ? '–' : formatValue(headline, series.unit)}
              </span>
              {comparison && (
                <span
                  className="text-xs"
                  title={
                    series.aggregate === 'last'
                      ? 'Compared with the start of the range'
                      : `Compared with the ${props.totalDays} days before`
                  }
                >
                  <Delta change={comparison} />
                </span>
              )}
            </p>
            <p className="text-xs text-muted-foreground">{caption}</p>
            {dailyFrom && (
              <p className="mt-1 max-w-[12rem] text-xs text-muted-foreground">
                TikTok before {formatDay(dailyFrom)}: each video&apos;s views on the day it was posted.
              </p>
            )}
            {series.sources.length > 1 && (
              <dl className="mt-2 grid grid-cols-[auto_auto] justify-start gap-x-4 text-xs">
                {series.sources.map((source) => {
                  const value = source.summary
                  return (
                    <div key={source.source} className="contents">
                      <dt className="text-muted-foreground">
                        <SourceLogo source={source.source} />
                      </dt>
                      <dd className="figures text-right">
                        {value === null || value === undefined ? '–' : formatValue(value, series.unit)}
                      </dd>
                    </div>
                  )
                })}
              </dl>
            )}
          </>
        )}
      </div>

      {empty ? (
        <p className="px-6 pt-1 pb-4 text-sm text-muted-foreground md:self-center md:py-4">
          {emptyReason(series, props.reporting, props.connected)}
        </p>
      ) : (
        <div
          onPointerMove={props.onPoint}
          onPointerDown={props.onPoint}
          // On wide screens the plot stretches to the row, which the numbers on the left (such as
          // a per-store breakdown) can make taller; it never gets shorter than on its own.
          className={`relative mt-5 mb-4 h-20 touch-pan-y md:mt-6 md:h-auto md:min-h-20 ${PLOT_INSET}`}
        >
          <BandShade band={props.band} percent={percent} />
          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible"
            aria-hidden="true"
          >
            {scale.ticks.map((tick) => (
              <line
                key={tick}
                x1={0}
                x2={VIEW_W}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--border)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {fitted && (
              <defs>
                <linearGradient id={fadeId} x1={0} y1={0} x2={0} y2={1}>
                  <stop offset="0%" stopColor={stage.stroke} stopOpacity={0.2} />
                  <stop offset="100%" stopColor={stage.stroke} stopOpacity={0} />
                </linearGradient>
              </defs>
            )}
            {/* On a fitted axis the bottom is not 0, so the fill fades out rather than reading as an amount. */}
            <path
              d={areaPath(series.values, y(Math.max(0, low)), y, periods.length)}
              fill={fitted ? `url(#${fadeId})` : stage.stroke}
              fillOpacity={fitted ? 1 : 0.1}
            />
            <path
              d={linePath(series.values, y, periods.length)}
              fill="none"
              stroke={stage.stroke}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            {/* Not a total yet: lighter and dashed, so it does not read as a drop or a rise. */}
            {!fitted && <path d={areaPath(partial, y(0), y, periods.length)} fill={stage.stroke} fillOpacity={0.04} />}
            <path
              d={linePath(partial, y, periods.length)}
              fill="none"
              stroke={stage.stroke}
              strokeOpacity={0.7}
              strokeWidth={2}
              strokeDasharray="4 4"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>

          {scale.ticks.map((tick) => (
            <span
              key={tick}
              className="figures pointer-events-none absolute right-full mr-2 -translate-y-1/2 text-[11px] leading-none whitespace-nowrap text-muted-foreground"
              style={{ top: `${yPercent(tick)}%` }}
            >
              {formatTick(tick, series.unit)}
            </span>
          ))}

          {dailyFromIndex > 0 && (
            <span
              className="pointer-events-none absolute inset-y-0 border-l border-dashed border-muted-foreground/60"
              style={{ left: `${percent(dailyFromIndex)}%` }}
              title={`TikTok views are daily from ${formatDay(dailyFrom ?? '')}`}
              aria-hidden="true"
            />
          )}

          {active !== null && (
            <span
              className="pointer-events-none absolute inset-y-0 w-px bg-foreground/40"
              style={{ left: `${percent(active)}%` }}
              aria-hidden="true"
            />
          )}

          {pointedLabel !== null && (
            <span
              className={`figures pointer-events-none absolute z-10 rounded-md bg-card px-1.5 py-0.5 text-xs leading-none font-semibold whitespace-nowrap shadow-sm ring-1 ring-foreground/10 ${
                pointed === null || (active !== null && isPartial(active)) ? 'text-muted-foreground' : 'text-foreground'
              }`}
              style={{
                left: `${pointedLeft}%`,
                top: `${pointed === null ? 50 : yPercent(pointed)}%`,
                // Beside the dot, on the side with room; level with it.
                transform: `translate(${pointedLeft > 80 ? 'calc(-100% - 10px)' : '10px'}, -50%)`,
              }}
              aria-hidden="true"
            >
              {pointedLabel}
            </span>
          )}

          {shownIndex !== null && shownValue !== null && (
            <span
              className={`pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ${
                shownPartial ? 'border-2 bg-card ring-card' : 'ring-card'
              }`}
              style={{
                left: `${percent(shownIndex)}%`,
                top: `${yPercent(shownValue)}%`,
                ...(shownPartial ? { borderColor: stage.stroke } : { backgroundColor: stage.stroke }),
              }}
              aria-hidden="true"
            />
          )}
        </div>
      )}
    </div>
  )
}

/** How close, in percent of the axis, a date may sit to the marked day before it is hidden. */
const TICK_CLEARANCE = 7

/**
 * The dates, above every row. While a day is pointed at, it is named here once, over the
 * crosshair, and the dates it would cover step aside; the rows only add what is their own.
 */
function DateAxis(props: {
  periods: Period[]
  by: Grouping
  percent: (index: number) => number
  active: number | null
  label: string
}) {
  const { periods, by, percent, active } = props
  const indexes = tickIndexes(periods.length)
  const last = periods.length - 1
  const marked = active === null ? null : percent(active)
  // Near the edges the label hangs inwards, so it is never cut off.
  const align = marked === null ? '' : marked < 8 ? '' : marked > 92 ? '-translate-x-full' : '-translate-x-1/2'
  return (
    <div className="border-b border-border md:grid md:grid-cols-[13rem_1fr]" aria-hidden="true">
      <div className="hidden md:block" />
      <div className={`relative h-9 ${PLOT_INSET}`}>
        {indexes.map((index) => (
          <span
            key={index}
            className={`figures absolute top-2.5 text-xs whitespace-nowrap text-muted-foreground ${
              index === 0 ? '' : index === last ? '-translate-x-full' : '-translate-x-1/2'
            } ${marked !== null && Math.abs(percent(index) - marked) < TICK_CLEARANCE ? 'invisible' : ''}`}
            style={{ left: `${percent(index)}%` }}
          >
            {periods[index] ? formatPeriodTick(periods[index], by, periods) : ''}
          </span>
        ))}
        {marked !== null && (
          <>
            <span className="absolute top-7 bottom-0 w-px bg-foreground/40" style={{ left: `${marked}%` }} />
            <span
              className={`figures absolute top-2 rounded-md bg-foreground px-2 py-1 text-xs leading-none font-medium whitespace-nowrap text-background ${align}`}
              style={{ left: `${marked}%` }}
            >
              {props.label}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

function TimelineTable({ periods, by, series }: { periods: Period[]; by: Grouping; series: Series[] }) {
  // Newest first: the recent days are the ones people look up.
  const order = periods.map((_, index) => index).reverse()
  return (
    <div className="mt-4 max-h-[28rem] overflow-auto rounded-xl bg-card ring-1 ring-foreground/10">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <caption className="sr-only">{GROUPING_ADJECTIVES[by]} values for every funnel step</caption>
        <thead className="sticky top-0 bg-card">
          <tr className="border-b border-border text-muted-foreground">
            <th scope="col" className="px-6 py-3 text-left font-medium">
              {GROUPING_LABELS[by]}
            </th>
            {series.map((entry) => (
              <th key={entry.key} scope="col" className="px-6 py-3 text-right font-medium">
                {entry.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {order.map((index) => (
            <tr key={periods[index]?.from} className="border-b border-border last:border-b-0">
              <th scope="row" className="px-6 py-2 text-left font-normal whitespace-nowrap">
                {periods[index] ? formatPeriod(periods[index], by) : ''}
                {periods[index] && by !== 'day' && coverage(periods[index]) && (
                  <span className="text-muted-foreground"> · {coverage(periods[index])}</span>
                )}
              </th>
              {series.map((entry) => {
                const value = entry.values[index] ?? null
                const soFar = value === null ? (entry.partial?.[index] ?? null) : null
                return (
                  <td key={entry.key} className="figures px-6 py-2 text-right">
                    {value !== null ? (
                      formatValue(value, entry.unit)
                    ) : soFar !== null ? (
                      <span className="text-muted-foreground">{formatValue(soFar, entry.unit)} so far</span>
                    ) : (
                      '–'
                    )}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Runs of consecutive days that have a value, as [index, value] pairs. */
function runs(values: Values): [number, number][][] {
  const result: [number, number][][] = []
  let current: [number, number][] = []
  values.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) result.push(current)
      current = []
    } else {
      current.push([index, value])
    }
  })
  if (current.length > 0) result.push(current)
  return result
}

const xAt = (index: number, count: number) => (count <= 1 ? VIEW_W / 2 : (index / (count - 1)) * VIEW_W)

function linePath(values: Values, y: (value: number) => number, count: number): string {
  return runs(values)
    .map((run) => {
      const [first, ...rest] = run
      if (!first) return ''
      const start = `M${xAt(first[0], count)},${y(first[1])}`
      // A lone day still gets a visible mark: a zero-length segment with a round cap.
      if (rest.length === 0) return `${start}h0.01`
      return start + rest.map(([index, value]) => `L${xAt(index, count)},${y(value)}`).join('')
    })
    .join('')
}

function areaPath(values: Values, base: number, y: (value: number) => number, count: number): string {
  return runs(values)
    .filter((run) => run.length > 1)
    .map((run) => {
      const first = run[0]
      const last = run[run.length - 1]
      if (!first || !last) return ''
      const top = run.map(([index, value]) => `L${xAt(index, count)},${y(value)}`).join('')
      return `M${xAt(first[0], count)},${base}${top}L${xAt(last[0], count)},${base}Z`
    })
    .join('')
}
