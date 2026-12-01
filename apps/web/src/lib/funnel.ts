/**
 * The funnel's shape, shared by the funnel chart on the pages and the funnel on the recap card,
 * so both draw a stage the same width.
 */

/** The share of a stage left empty below it, so the stages read as steps. */
export const FUNNEL_GAP = 0.1
/** The narrowest stage keeps this share of the full width, so it never disappears. */
export const FUNNEL_MIN_WIDTH = 0.16
/** How much a last stage narrows towards its bottom, with no stage after it to narrow into. */
export const FUNNEL_LAST_NARROWING = 0.86

/**
 * Each stage's width as a share of the full width, on a log scale over the stages with numbers.
 * A stage without one (null) takes the width of the next stage that has one, so it reads as a
 * step that is there but not measured.
 */
export function funnelWidths(values: (number | null)[]): number[] {
  const logs = values.map((value) => (value === null ? null : Math.log10(Math.max(value, 1))))
  const known = logs.filter((value): value is number => value !== null)
  const top = Math.max(...known)
  const bottom = Math.min(...known)
  const widths = logs.map((value) =>
    value === null ? null : top === bottom ? 1 : FUNNEL_MIN_WIDTH + ((1 - FUNNEL_MIN_WIDTH) * (value - bottom)) / (top - bottom),
  )
  return widths.map((width, index) => width ?? widths.slice(index + 1).find((next) => next !== null) ?? 1)
}
