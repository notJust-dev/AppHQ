import type { CSSProperties, ReactNode } from 'react'
import { HQ_PATH } from '@/components/Brand'
import { FUNNEL_GAP, FUNNEL_LAST_NARROWING, funnelWidths } from '@/lib/funnel'
import { formatMoney } from '@/lib/format'
import {
  cardSubtitle,
  changeLine,
  donutSlices,
  donutTotal,
  formatCardValue,
  funnelStages,
  monthInitial,
  monthTitle,
  pickTiles,
  revenueHeadline,
  type CardId,
  type Headline,
  type Recap,
  type Tone,
} from '@/lib/recap'
import { shareLabel } from '@/lib/revenue-slices'

/**
 * The recap cards, drawn for Satori: 1080 × 1350 (4:5, what X and LinkedIn show whole), always
 * in the dashboard's dark palette, whatever theme the person uses. Satori lays out with flexbox
 * only, and draws no text inside an SVG, so text sits over the shapes as positioned elements.
 */

export const CARD_WIDTH = 1080
export const CARD_HEIGHT = 1350

/** The dark theme's colours (styles.css), and the stage colours of the funnel. */
const C = {
  background: '#151618',
  tile: '#1c1d20',
  border: '#2b2d31',
  text: '#ecedef',
  muted: '#9aa0aa',
  faint: '#6c727c',
  positive: '#4cc38a',
  negative: '#f28b82',
  views: '#3d8ef0',
  downloads: '#1a9f72',
  revenue: '#e06a37',
  revenueDeep: '#b4562d',
  pastBar: '#6b3a24',
  badge: '#3a2418',
  badgeText: '#f0a37f',
}

const PAD = 56
const INNER = CARD_WIDTH - 2 * PAD
const GAP = 28
const SMALL = 38

const toneColor = (tone: Tone) => (tone === 'positive' ? C.positive : tone === 'negative' ? C.negative : C.muted)

/** Each tile's colour: the funnel stage it belongs to. */
const TILE_COLORS: Record<string, string> = {
  mrr: C.revenue,
  revenue: C.revenue,
  activeSubs: C.revenue,
  downloads: C.downloads,
  socialViews: C.views,
  trials: C.revenueDeep,
  newCustomers: C.revenueDeep,
}

/** Roughly how wide a text is at a font size of 1, in IBM Plex Sans 500. */
function textWidth(text: string): number {
  let width = 0
  for (const char of text) {
    if (/[0-9$#]/.test(char)) width += 0.6
    else if (/[,.:;'’ ]/.test(char)) width += 0.28
    else if (char === '%') width += 0.86
    else if (/[A-Z]/.test(char)) width += 0.66
    else width += 0.54
  }
  return width
}

/** The largest font size up to `max` at which `text` fits in `width`. */
const fitFont = (text: string, max: number, width: number) => Math.min(max, Math.floor(width / textWidth(text)))

function Swatch({ color, size = 24 }: { color: string; size?: number }) {
  return <div style={{ width: size, height: size, borderRadius: size * 0.3, background: color, flexShrink: 0 }} />
}

function Header({ recap, card, aside }: { recap: Recap; card: CardId; aside?: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ fontSize: 55, fontWeight: 500 }}>{monthTitle(recap.month)}</div>
        <div style={{ fontSize: SMALL, color: C.muted }}>{cardSubtitle(card, recap)}</div>
      </div>
      {aside}
    </div>
  )
}

/** The mark and the name written as its address, in Geist: on every card. */
function Footer() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
      <svg width={68} height={68} viewBox="0 0 32 32">
        <rect width="32" height="32" rx="8" fill={C.text} />
        <path d={HQ_PATH} fill={C.background} />
      </svg>
      <div style={{ fontFamily: 'Geist', fontWeight: 600, fontSize: 44, color: C.text, letterSpacing: -0.9 }}>AppHQ.io</div>
    </div>
  )
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        width: CARD_WIDTH,
        height: CARD_HEIGHT,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: PAD,
        background: C.background,
        color: C.text,
        fontFamily: 'IBM Plex Sans',
        fontSize: SMALL,
        lineHeight: 1.3,
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      {children}
    </div>
  )
}

/** A month's daily values as a line, with gaps where nothing reported. */
function Sparkline({ values, color, width, height }: { values: (number | null)[]; color: string; width: number; height: number }) {
  const present = values.filter((value): value is number => value !== null)
  const stroke = 5
  if (present.length < 2) return <div style={{ width, height }} />
  const low = Math.min(...present)
  const high = Math.max(...present)
  const x = (index: number) => (values.length === 1 ? 0 : (index / (values.length - 1)) * (width - stroke) + stroke / 2)
  const y = (value: number) => (high === low ? height / 2 : stroke + (1 - (value - low) / (high - low)) * (height - 2 * stroke))
  let path = ''
  let drawing = false
  values.forEach((value, index) => {
    if (value === null) {
      drawing = false
      return
    }
    path += `${drawing ? 'L' : 'M'}${x(index).toFixed(1)} ${y(value).toFixed(1)} `
    drawing = true
  })
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <path d={path.trim()} fill="none" stroke={color} strokeWidth={stroke} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

function Tile({ tile, recap, width, big }: { tile: Headline; recap: Recap; width: number; big: boolean }) {
  const color = TILE_COLORS[tile.key] ?? C.muted
  const value = formatCardValue(tile.value ?? 0, tile.unit)
  const line = changeLine(tile, recap.previousMonth)
  const inner = width - 6 - 68
  const sparkHeight = big ? 260 : width > INNER / 2 ? 150 : Math.round(inner * 0.3)
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width,
        boxSizing: 'border-box',
        background: C.tile,
        border: `3px solid ${C.border}`,
        borderRadius: 27,
        padding: '30px 34px 24px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 17, color: C.muted }}>
        <Swatch color={color} />
        <div>{tile.label}</div>
      </div>
      <div style={{ fontSize: fitFont(value, big ? 120 : 75, inner), fontWeight: 500, marginTop: 4 }}>{value}</div>
      <div style={{ color: line ? toneColor(line.tone) : C.faint, height: SMALL * 1.3 }}>{line?.text ?? ''}</div>
      <div style={{ display: 'flex', marginTop: 14 }}>
        <Sparkline values={tile.daily} color={color} width={inner} height={sparkHeight} />
      </div>
    </div>
  )
}

/** Up to four tiles: two by two; with three, the first across the top; with one or two, full width. */
function OverviewCard({ recap }: { recap: Recap }) {
  const tiles = pickTiles(recap)
  const half = (INNER - GAP) / 2
  const rows: Headline[][] =
    tiles.length === 4 ? [tiles.slice(0, 2), tiles.slice(2)] : tiles.length === 3 ? [tiles.slice(0, 1), tiles.slice(1)] : tiles.map((tile) => [tile])
  return (
    <Frame>
      <Header recap={recap} card="overview" />
      <div style={{ display: 'flex', flexDirection: 'column', gap: GAP }}>
        {rows.map((row, index) => (
          <div key={index} style={{ display: 'flex', gap: GAP }}>
            {row.map((tile) => (
              <Tile key={tile.key} tile={tile} recap={recap} width={row.length === 1 ? INNER : half} big={tiles.length === 1} />
            ))}
          </div>
        ))}
      </div>
      <Footer />
    </Frame>
  )
}

const DONUT = 510

/** Revenue by app as a donut, the month's total in its middle, and a legend under it. */
function AppsCard({ recap }: { recap: Recap }) {
  const slices = donutSlices(recap)
  const total = formatMoney(donutTotal(recap))
  // Drawn as dashes on one circle, in a 150 box: radius 54, 18 wide.
  const circumference = 2 * Math.PI * 54
  let start = 0
  const arcs = slices.map((slice) => {
    const length = slice.share * circumference
    const arc = { color: slice.color, dash: Math.max(length - 2, 0.6), offset: -start }
    start += length
    return arc
  })
  const hole = ((54 - 9) * 2 * DONUT) / 150 - 40
  return (
    <Frame>
      <Header recap={recap} card="apps" />
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <div style={{ display: 'flex', position: 'relative', width: DONUT, height: DONUT }}>
          <svg width={DONUT} height={DONUT} viewBox="0 0 150 150" style={{ position: 'absolute', top: 0, left: 0 }}>
            <g transform="rotate(-90 75 75)" fill="none" strokeWidth="18">
              {arcs.map((arc, index) => (
                <circle
                  key={index}
                  cx="75"
                  cy="75"
                  r="54"
                  stroke={arc.color}
                  strokeDasharray={`${arc.dash.toFixed(2)} ${circumference.toFixed(2)}`}
                  strokeDashoffset={arc.offset.toFixed(2)}
                />
              ))}
            </g>
          </svg>
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: DONUT,
              height: DONUT,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div style={{ fontSize: fitFont(total, 68, hole), fontWeight: 500 }}>{total}</div>
            <div style={{ color: C.muted }}>revenue</div>
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {slices.map((slice) => (
          <div key={slice.label + slice.revenue} style={{ display: 'flex', alignItems: 'center', gap: 24, height: 75, fontSize: 41 }}>
            <Swatch color={slice.color} />
            <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{slice.label}</div>
            <div>{formatMoney(slice.revenue)}</div>
            <div style={{ width: 104, textAlign: 'right', fontSize: SMALL, color: C.muted, justifyContent: 'flex-end', display: 'flex' }}>
              {shareLabel(slice)}
            </div>
          </div>
        ))}
      </div>
      <Footer />
    </Frame>
  )
}

const FUNNEL_WIDTH = 376
const STAGE_HEIGHT = 200

/** The way from views to paying users: the funnel's shape, and each stage's number and rate. */
function FunnelCard({ recap }: { recap: Recap }) {
  const stages = funnelStages(recap)
  const widths = funnelWidths(stages.map((stage) => stage.value))
  const shape = stages.map((stage, index) => {
    const top = (widths[index] ?? 1) * FUNNEL_WIDTH
    const bottom = (widths[index + 1] ?? (widths[index] ?? 1) * FUNNEL_LAST_NARROWING) * FUNNEL_WIDTH
    const y0 = index * STAGE_HEIGHT
    const y1 = (index + 1 - FUNNEL_GAP) * STAGE_HEIGHT
    const mid = FUNNEL_WIDTH / 2
    const points = [
      [mid - top / 2, y0],
      [mid + top / 2, y0],
      [mid + bottom / 2, y1],
      [mid - bottom / 2, y1],
    ]
    return { color: stage.color, points: points.map(([px, py]) => `${px!.toFixed(1)},${py!.toFixed(1)}`).join(' ') }
  })
  const height = stages.length * STAGE_HEIGHT
  return (
    <Frame>
      <Header recap={recap} card="funnel" />
      <div style={{ display: 'flex', gap: 42 }}>
        <svg width={FUNNEL_WIDTH} height={height} viewBox={`0 0 ${FUNNEL_WIDTH} ${height}`}>
          {shape.map((band, index) => (
            <polygon key={index} points={band.points} fill={band.color} />
          ))}
        </svg>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          {stages.map((stage) => (
            <div
              key={stage.key}
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                height: STAGE_HEIGHT,
                paddingBottom: FUNNEL_GAP * STAGE_HEIGHT,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 17, color: C.muted }}>
                <Swatch color={stage.color} />
                <div>{stage.label}</div>
              </div>
              <div style={{ fontSize: 55, fontWeight: 500 }}>{formatCardValue(stage.value, 'count')}</div>
              {stage.rate && <div style={{ color: C.muted }}>{stage.rate}</div>}
            </div>
          ))}
        </div>
      </div>
      <Footer />
    </Frame>
  )
}

const BARS_HEIGHT = 510
const BAR_GAP = 17

/** Revenue for each month, this one highlighted, with this month's revenue and change on top. */
function MonthsCard({ recap }: { recap: Recap }) {
  const months = recap.months
  const top = Math.max(...months.map((entry) => entry.revenue), 0)
  const revenue = revenueHeadline(recap)
  const value = formatMoney(revenue?.value ?? months.at(-1)?.revenue ?? 0)
  const line = revenue ? changeLine(revenue, recap.previousMonth, true) : null
  const column = Math.min((INNER - BAR_GAP * (months.length - 1)) / months.length, 120)
  const badge: CSSProperties = { fontSize: SMALL, background: C.badge, color: C.badgeText, borderRadius: 14, padding: '6px 24px', marginTop: 8 }
  return (
    <Frame>
      <Header recap={recap} card="months" aside={recap.bestMonth ? <div style={badge}>Best month yet</div> : undefined} />
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ fontSize: fitFont(value, 88, INNER), fontWeight: 500 }}>{value}</div>
        {line && <div style={{ fontSize: 41, color: toneColor(line.tone) }}>{line.text}</div>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'flex-end', gap: BAR_GAP }}>
        {months.map((entry, index) => {
          const current = index === months.length - 1
          const height = top > 0 && entry.revenue > 0 ? Math.max(6, Math.round((entry.revenue / top) * BARS_HEIGHT)) : 0
          return (
            <div key={entry.month} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: column }}>
              <div style={{ display: 'flex', alignItems: 'flex-end', height: BARS_HEIGHT, width: column }}>
                <div style={{ width: column, height, background: current ? C.revenue : C.pastBar, borderRadius: '7px 7px 0 0' }} />
              </div>
              <div style={{ marginTop: 14, color: current ? C.text : C.faint }}>{monthInitial(entry.month)}</div>
            </div>
          )
        })}
      </div>
      <Footer />
    </Frame>
  )
}

/** The card as a Satori element. */
export function cardElement(card: CardId, recap: Recap) {
  switch (card) {
    case 'overview':
      return <OverviewCard recap={recap} />
    case 'apps':
      return <AppsCard recap={recap} />
    case 'funnel':
      return <FunnelCard recap={recap} />
    case 'months':
      return <MonthsCard recap={recap} />
  }
}
