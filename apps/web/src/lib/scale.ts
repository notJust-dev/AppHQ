/**
 * A y-axis that ends on a round number just above `max`, with ticks at clean steps: 0, 100K,
 * 200K, 300K rather than 0, 70K, 140K, 210K. Counts get whole-number steps only.
 */
export function niceScale(
  max: number,
  options: { maxSteps?: number; integer?: boolean } = {},
): { max: number; ticks: number[] } {
  const { maxSteps = 3, integer = false } = options
  if (!(max > 0)) return { max: 1, ticks: [0] }

  const power = 10 ** Math.floor(Math.log10(max / maxSteps))
  const candidates = [1, 2, 2.5, 5, 10, 20, 25, 50, 100]
    .map((m) => m * power)
    .filter((step) => !integer || (step >= 1 && Number.isInteger(step)))
  // The smallest round step that covers `max` in at most `maxSteps`: the tightest top.
  const step =
    candidates.find((candidate) => Math.ceil(max / candidate) <= maxSteps) ??
    Math.ceil(max / maxSteps)
  const top = Math.ceil(max / step) * step

  const ticks: number[] = []
  for (let tick = 0; tick <= top + step / 1000; tick += step) {
    ticks.push(Number(tick.toPrecision(12)))
  }
  return { max: top, ticks }
}

/** Up to `count` evenly spaced indexes into `length` items, always including the first and last. */
export function tickIndexes(length: number, count = 6): number[] {
  if (length <= 1) return length === 1 ? [0] : []
  const step = Math.max(1, Math.ceil((length - 1) / (count - 1)))
  const last = length - 1
  const indexes: number[] = []
  for (let index = 0; index < last; index += step) indexes.push(index)
  // Drop the tick before the last one when it would crowd it.
  if (indexes.length > 1 && last - (indexes.at(-1) ?? 0) < step * 0.75) indexes.pop()
  indexes.push(last)
  return indexes
}

/**
 * A y-axis fitted to the values rather than starting at 0, for levels such as MRR, where the
 * change is the point and 8,000 to 8,200 would be a flat line on a scale from 0. The range is
 * padded a little and widened to at least `minSpan` of the largest value, so a few dollars'
 * wobble does not fill the row. It never dips below 0 for values that do not.
 */
export function rangeScale(
  low: number,
  high: number,
  options: { maxSteps?: number; integer?: boolean; minSpan?: number } = {},
): { min: number; max: number; ticks: number[] } {
  const { maxSteps = 3, integer = false, minSpan = 0.02 } = options
  if (!(high > 0) || !Number.isFinite(low)) {
    const zero = niceScale(high, { maxSteps, integer })
    return { min: 0, ...zero }
  }

  const floor = Math.abs(high) * minSpan
  let from = low
  let to = high
  if (to - from < floor) {
    const middle = (from + to) / 2
    from = middle - floor / 2
    to = middle + floor / 2
  }
  const pad = (to - from) * 0.1
  from -= pad
  to += pad
  if (low >= 0) from = Math.max(0, from)

  const span = to - from
  const power = 10 ** Math.floor(Math.log10(span / maxSteps))
  const candidates = [1, 2, 2.5, 5, 10, 20, 25, 50, 100]
    .map((m) => m * power)
    .filter((step) => !integer || (step >= 1 && Number.isInteger(step)))
  const stepsFor = (step: number) => Math.ceil(to / step) - Math.floor(from / step)
  const step = candidates.find((candidate) => stepsFor(candidate) <= maxSteps) ?? Math.ceil(span / maxSteps)
  const min = Math.floor(from / step) * step
  const max = Math.ceil(to / step) * step

  const ticks: number[] = []
  for (let tick = min; tick <= max + step / 1000; tick += step) {
    ticks.push(Number(tick.toPrecision(12)))
  }
  return { min, max, ticks }
}
