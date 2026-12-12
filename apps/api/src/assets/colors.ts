/**
 * The colours an app can have, by name. Only the name is stored: the dashboard draws each in a
 * shade for its light theme and one for its dark theme (`--app-*` in apps/web/src/styles.css),
 * picked so that any two of them can be told apart side by side.
 */
export const APP_COLORS = ['blue', 'brown', 'teal', 'yellow', 'pink', 'green', 'purple', 'red'] as const

export type AppColor = (typeof APP_COLORS)[number]

/**
 * A random colour for a new app, out of those the fewest of the organization's apps have, so
 * none repeats before all are in use. `taken` is the colour of every app it already has.
 */
export function pickAppColor(taken: readonly (AppColor | null)[], random: () => number = Math.random): AppColor {
  const uses = (color: AppColor) => taken.filter((other) => other === color).length
  const fewest = Math.min(...APP_COLORS.map(uses))
  const free = APP_COLORS.filter((color) => uses(color) === fewest)
  return free[Math.floor(random() * free.length)]!
}
