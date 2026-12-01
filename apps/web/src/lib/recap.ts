import { change, formatCompact, formatCount, formatMoney, formatRatio, type Change } from '@/lib/format'
import type { Recap } from '@/lib/queries'

/**
 * The monthly recap: shareable cards that sum up a month of the portfolio. Everything here is
 * plain functions of the recap, shared by the Recap page, the card images and the PDF, so they
 * always agree on what is offered and what it says.
 */

export type { Recap }
export type Headline = Recap['headlines'][number]

/** A month as YYYY-MM, as the API takes it. */
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

/** The cards, in the order they are offered and put in the PDF. */
export const CARDS = ['overview', 'apps', 'funnel', 'months'] as const
export type CardId = (typeof CARDS)[number]

export const isCardId = (value: string): value is CardId => (CARDS as readonly string[]).includes(value)

/** A card's short name, where the Recap page lists the cards. */
export const CARD_TITLES: Record<CardId, string> = {
  overview: 'Overview',
  apps: 'Revenue by app',
  funnel: 'Funnel',
  months: 'Revenue by month',
}

/** The most tiles the overview card holds. */
export const MAX_TILES = 4
/** The most slices the donut has; past it, the smallest apps are added up as "Other". */
export const MAX_SLICES = 5

const MONTH_LONG = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
const MONTH_SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })

const firstOf = (month: string) => new Date(`${month}-01T00:00:00Z`)

/** "November 2026". */
export const monthTitle = (month: string) => `${MONTH_LONG.format(firstOf(month))} ${month.slice(0, 4)}`
/** "November". */
export const monthLong = (month: string) => MONTH_LONG.format(firstOf(month))
/** "Nov". */
export const monthShort = (month: string) => MONTH_SHORT.format(firstOf(month))
/** "N", under a month's bar. */
export const monthInitial = (month: string) => monthLong(month).charAt(0)

/** A card's line under the month. */
export function cardSubtitle(card: CardId, recap: Recap): string {
  switch (card) {
    case 'overview':
      return 'App portfolio recap'
    case 'apps':
      return 'Revenue by app'
    case 'funnel':
      return 'From views to paying users'
    case 'months':
      return `Revenue, last ${recap.months.length} months`
  }
}

/**
 * A number as the cards show it: money in full (with cents under $100), counts in full up to
 * 100,000 and compact past it (612K, 12.4M), so a tile's value always fits.
 */
export function formatCardValue(value: number, unit: 'count' | 'usd'): string {
  if (unit === 'usd') return formatMoney(value)
  return value < 100_000 ? formatCount(value) : formatCompact(value)
}

/** The headline numbers with data, in the recap's order of importance. */
export const headlinesWithData = (recap: Recap) => recap.headlines.filter((entry) => entry.value !== null)

/** The overview card's tiles: the first four headline numbers that have data. */
export const pickTiles = (recap: Recap, count = MAX_TILES): Headline[] => headlinesWithData(recap).slice(0, count)

/** The change against the previous month, or null when there is no comparison. */
export function headlineChange(headline: Headline): Change | null | 'none' {
  if (!headline.compare) return 'none'
  return change(headline.compare.current, headline.compare.previous)
}

export type Tone = 'positive' | 'negative' | 'muted'

/**
 * A change as a card reads it: "+6% vs Oct", "−8% vs Oct", "no change" under half a percent
 * either way, "new" when the previous month was zero; null when there is no comparison.
 * `longMonth` writes the month in full ("vs October").
 */
export function changeLine(headline: Headline, previousMonth: string, longMonth = false): { text: string; tone: Tone } | null {
  const moved = headlineChange(headline)
  if (moved === 'none') return null
  if (moved === null || moved.direction === 'flat') return { text: 'no change', tone: 'muted' }
  if (moved.label === 'new') return { text: 'new', tone: 'muted' }
  const against = `vs ${longMonth ? monthLong(previousMonth) : monthShort(previousMonth)}`
  return moved.direction === 'up'
    ? { text: `+${moved.label} ${against}`, tone: 'positive' }
    : { text: `−${moved.label} ${against}`, tone: 'negative' }
}

/** Apps that earned something this month, the most first. */
export const earningApps = (recap: Recap) => recap.appRevenue.filter((entry) => entry.revenue > 0)

/** The donut's shades, the largest app first; the last is for "Other". */
export const SLICE_COLORS = ['#e06a37', '#b4562d', '#874224', '#5c2f1c'] as const
export const OTHER_COLOR = '#3d2318'

export interface Slice {
  label: string
  revenue: number
  /** Of the month's revenue across the earning apps, 0 to 1. */
  share: number
  /** The share as a whole percent. The slices' percents add up to 100. */
  percent: number
  color: string
  /** The slice adds up several apps. */
  other: boolean
  /** The slice names one app. */
  appId: string | null
}

/**
 * The donut's slices: each earning app, most first, or with more than five, the top four and
 * the rest added up as "Other".
 */
export function donutSlices(recap: Recap): Slice[] {
  const earning = earningApps(recap)
  const total = earning.reduce((sum, entry) => sum + entry.revenue, 0)
  if (total === 0) return []
  const shown = earning.length > MAX_SLICES ? earning.slice(0, MAX_SLICES - 1) : earning
  const slices: Omit<Slice, 'percent'>[] = shown.map((entry, index) => ({
    label: entry.app.name,
    revenue: entry.revenue,
    share: entry.revenue / total,
    color: SLICE_COLORS[index] ?? OTHER_COLOR,
    other: false,
    appId: entry.app.id,
  }))
  if (earning.length > MAX_SLICES) {
    const rest = earning.slice(MAX_SLICES - 1).reduce((sum, entry) => sum + entry.revenue, 0)
    slices.push({ label: 'Other', revenue: Math.round(rest * 100) / 100, share: rest / total, color: OTHER_COLOR, other: true, appId: null })
  }
  const percents = wholePercents(slices.map((slice) => slice.share))
  return slices.map((slice, index) => ({ ...slice, percent: percents[index] ?? 0 }))
}

/**
 * Shares as whole percents that add up to their total (100 for the shares of a whole): each
 * rounded down, then the percents left over go to the shares that lost the most. Rounding each
 * on its own can add up to 99 or 101.
 */
export function wholePercents(shares: number[]): number[] {
  const exact = shares.map((share) => share * 100)
  const percents = exact.map(Math.floor)
  const left = Math.round(exact.reduce((sum, value) => sum + value, 0)) - percents.reduce((sum, value) => sum + value, 0)
  const byLoss = exact.map((value, index) => ({ index, loss: value - Math.floor(value) })).sort((a, b) => b.loss - a.loss)
  for (const { index } of byLoss.slice(0, Math.max(0, left))) percents[index] = (percents[index] ?? 0) + 1
  return percents
}

/** A slice's share as the card shows it, "52%"; "<1%" for a sliver. */
export const shareLabel = (slice: Slice) => (slice.percent === 0 ? '<1%' : `${slice.percent}%`)

/** The month's revenue across the apps, as the donut's middle shows it. */
export const donutTotal = (recap: Recap) => earningApps(recap).reduce((sum, entry) => sum + entry.revenue, 0)

/** The funnel's stage colours: views blue, downloads green, trials a revenue mix, paying orange. */
export const STAGE_COLORS = { views: '#3d8ef0', downloads: '#1a9f72', trials: '#88472d', converted: '#e06a37' } as const

export interface RecapStage {
  key: keyof typeof STAGE_COLORS
  label: string
  value: number
  color: string
  /** How this stage compares with the one before it, when both have numbers. */
  rate: string | null
}

/** A rate as a percent: one decimal under 10% ("8.9%"), whole above ("37%"). */
function percent(part: number, whole: number): string {
  const value = (part / whole) * 100
  return value < 10 ? `${formatRatio(value)}%` : `${formatCount(Math.round(value))}%`
}

/** The portfolio's funnel stages that have numbers, in order, each with its rate from the one before. */
export function funnelStages(recap: Recap): RecapStage[] {
  const { socialViews, downloads, trials, trialsConverted } = recap.funnel
  const stages: RecapStage[] = []
  if (socialViews !== null) {
    stages.push({ key: 'views', label: 'Social views', value: socialViews, color: STAGE_COLORS.views, rate: null })
  }
  if (downloads !== null) {
    stages.push({
      key: 'downloads',
      label: 'Downloads',
      value: downloads,
      color: STAGE_COLORS.downloads,
      rate: socialViews ? `${formatRatio((downloads / socialViews) * 1000)} per 1,000 views` : null,
    })
  }
  if (trials !== null) {
    stages.push({
      key: 'trials',
      label: 'Trials started',
      value: trials,
      color: STAGE_COLORS.trials,
      rate: downloads ? `${percent(trials, downloads)} of downloads` : null,
    })
  }
  if (trialsConverted !== null) {
    stages.push({
      key: 'converted',
      label: 'Trials converted',
      value: trialsConverted,
      color: STAGE_COLORS.converted,
      rate: trials ? `${percent(trialsConverted, trials)} of trials` : null,
    })
  }
  return stages
}

/** The revenue headline, which the months card leads with. */
export const revenueHeadline = (recap: Recap) => recap.headlines.find((entry) => entry.key === 'revenue') ?? null

/**
 * Which cards this recap can offer: the overview whenever a tile has data, revenue by app with
 * two earning apps or more, the funnel with two stages or more, the months with three or more.
 */
export function offeredCards(recap: Recap): CardId[] {
  return CARDS.filter((card) => {
    switch (card) {
      case 'overview':
        return pickTiles(recap).length > 0
      case 'apps':
        return earningApps(recap).length >= 2
      case 'funnel':
        return funnelStages(recap).length >= 2
      case 'months':
        return recap.months.length >= 3
    }
  })
}

/** Whether a card names apps, so privacy mode blurs it on screen. */
export const namesApps = (card: CardId) => card === 'apps'

/**
 * The recap with the apps' names taken out, for sharing the numbers without saying which apps
 * they are: "App 1", "App 2" and so on, from the app that earned the most.
 */
export function withoutAppNames(recap: Recap): Recap {
  return {
    ...recap,
    appRevenue: recap.appRevenue.map((entry, index) => ({ ...entry, app: { ...entry.app, name: `App ${index + 1}` } })),
  }
}

/** What a card shows, in words, for its image's alt text. */
export function cardAlt(card: CardId, recap: Recap): string {
  const title = monthTitle(recap.month)
  switch (card) {
    case 'overview':
      return `${title} recap card: ${pickTiles(recap)
        .map((tile) => {
          const line = changeLine(tile, recap.previousMonth, true)
          return `${tile.label} ${formatCardValue(tile.value ?? 0, tile.unit)}${line ? `, ${line.text.replace('−', 'minus ')}` : ''}`
        })
        .join('; ')}.`
    case 'apps':
      return `${title} revenue by app, a donut chart: ${donutSlices(recap)
        .map((slice) => `${slice.label} ${formatMoney(slice.revenue)} (${shareLabel(slice)})`)
        .join(', ')}.`
    case 'funnel':
      return `${title} funnel from views to paying users: ${funnelStages(recap)
        .map((stage) => `${stage.label} ${formatCardValue(stage.value, 'count')}`)
        .join(', ')}.`
    case 'months': {
      const revenue = revenueHeadline(recap)
      return `Revenue for each of the last ${recap.months.length} months, a bar chart: ${recap.months
        .map((entry) => `${monthShort(entry.month)} ${formatMoney(entry.revenue)}`)
        .join(', ')}.${revenue?.value != null ? ` ${title}: ${formatMoney(revenue.value)}.` : ''}${recap.bestMonth ? ' Best month yet.' : ''}`
    }
  }
}

/** The file a card downloads as. */
export const cardFileName = (card: CardId, month: string) => `apphq-recap-${month}-${card}.png`
export const pdfFileName = (month: string) => `apphq-recap-${month}.pdf`

/** What a card or PDF address adds to leave the apps' names out; only a card that names apps needs it. */
const namesParam = (cards: CardId[], hideNames: boolean) => (hideNames && cards.some(namesApps) ? '&names=hidden' : '')

/** Where a card's image is. The month is the one the page loaded, so page and image agree. */
export const cardUrl = (card: CardId, month: string, hideNames = false) =>
  `/recap/cards/${card}.png?month=${month}${namesParam([card], hideNames)}`
/** Where the PDF of some cards is; they go in the cards' own order, whatever the order given. */
export const pdfUrl = (cards: CardId[], month: string, hideNames = false) =>
  `/recap/recap.pdf?month=${month}&cards=${CARDS.filter((card) => cards.includes(card)).join(',')}${namesParam(cards, hideNames)}`

const isoDay = (date: Date) => date.toISOString().slice(0, 10)
const DAY_MS = 86_400_000

/**
 * The month whose recap the Overview announces on `now`'s day (UTC), or null: from a month's
 * last day through the 7th of the month after.
 */
export function bannerMonth(now: Date = new Date()): string | null {
  const today = isoDay(now)
  const tomorrow = isoDay(new Date(now.getTime() + DAY_MS))
  if (tomorrow.slice(0, 7) !== today.slice(0, 7)) return today.slice(0, 7)
  if (Number(today.slice(8, 10)) <= 7) return isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0))).slice(0, 7)
  return null
}
