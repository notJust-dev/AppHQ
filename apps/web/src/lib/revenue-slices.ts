/**
 * Revenue split by app, as a donut shows it. Shared by the Monetisation page and the monthly
 * recap's card, so both cut the same numbers the same way.
 */

/** The most slices a donut has; past it, the smallest apps are added up as "Other". */
export const MAX_SLICES = 5

export interface RevenueSlice {
  label: string
  revenue: number
  /** Of the revenue across the earning apps, 0 to 1. */
  share: number
  /** The share as a whole percent. The slices' percents add up to 100. */
  percent: number
  /** The slice adds up several apps. */
  other: boolean
  /** The one app the slice is, or null for "Other". */
  appId: string | null
}

/** A slice with the CSS colour it is drawn in. */
export interface ColoredSlice extends RevenueSlice {
  color: string
}

/**
 * A slice per earning app, the most first, or with more than five, the top four and the rest
 * added up as "Other". Apps that earned nothing, or gave back more than they earned, have no
 * share of a whole and are left out.
 */
export function revenueSlices(apps: { app: { id: string; name: string }; revenue: number | null }[]): RevenueSlice[] {
  const earning = apps
    .flatMap(({ app, revenue }) => (revenue !== null && revenue > 0 ? [{ app, revenue }] : []))
    .sort((a, b) => b.revenue - a.revenue)
  const total = earning.reduce((sum, entry) => sum + entry.revenue, 0)
  if (total === 0) return []
  const shown = earning.length > MAX_SLICES ? earning.slice(0, MAX_SLICES - 1) : earning
  const slices: Omit<RevenueSlice, 'percent'>[] = shown.map((entry) => ({
    label: entry.app.name,
    revenue: entry.revenue,
    share: entry.revenue / total,
    other: false,
    appId: entry.app.id,
  }))
  if (earning.length > MAX_SLICES) {
    const rest = earning.slice(MAX_SLICES - 1).reduce((sum, entry) => sum + entry.revenue, 0)
    slices.push({ label: 'Other', revenue: Math.round(rest * 100) / 100, share: rest / total, other: true, appId: null })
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

/** A slice's share as it is written, "52%"; "<1%" for a sliver. */
export const shareLabel = (slice: Pick<RevenueSlice, 'percent'>) => (slice.percent === 0 ? '<1%' : `${slice.percent}%`)
