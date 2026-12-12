import type { Overview } from '@/lib/queries'

/** One of the colours an app can have, by name (apps/api/src/assets/colors.ts). */
export type AppColor = NonNullable<Overview['apps'][number]['app']['color']>

/**
 * An app's own colour, as CSS: the same app looks the same in every chart that splits a number
 * by app. Grey for what is no single app, such as shared accounts or "Other".
 */
export const appColor = (color: AppColor | null | undefined) => (color ? `var(--app-${color})` : 'var(--faint)')

/**
 * The dark theme's `--app-*` and `--faint` from styles.css, for the recap cards: they are images,
 * always in the dark palette, and can't read the page's variables.
 */
export const DARK_APP_COLORS: Record<AppColor, string> = {
  blue: '#0d5ec8',
  brown: '#b34a00',
  teal: '#17b4a6',
  yellow: '#bc9903',
  pink: '#d0058f',
  green: '#347849',
  purple: '#b150f4',
  red: '#ea7477',
}
export const DARK_NO_APP_COLOR = '#6c727c'

/** An app's own colour on a recap card. */
export const cardAppColor = (color: AppColor | null | undefined) => (color ? DARK_APP_COLORS[color] : DARK_NO_APP_COLOR)
