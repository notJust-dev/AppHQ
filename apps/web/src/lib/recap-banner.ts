import { useSyncExternalStore } from 'react'

/**
 * Whether the person closed the Overview's "your recap is ready" banner for a month. Kept in
 * this browser only, like the theme and privacy mode; a new month brings the banner back.
 */
const KEY = 'recap-banner-dismissed'

const listeners = new Set<() => void>()

function dismissedMonth(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    // Storage can be off (a private window): the banner then shows until closed on the page.
    return null
  }
}

let closedHere: string | null = null

export function dismissRecapBanner(month: string) {
  closedHere = month
  try {
    localStorage.setItem(KEY, month)
  } catch {
    // As above: closed for this page only.
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Whether the banner for `month` was closed. The server cannot know, so it renders the banner
 * as closed, and the page shows it after hydration when it wasn't.
 */
export function useRecapBannerDismissed(month: string | null): boolean {
  return useSyncExternalStore(
    subscribe,
    () => month === null || closedHere === month || dismissedMonth() === month,
    () => true,
  )
}
