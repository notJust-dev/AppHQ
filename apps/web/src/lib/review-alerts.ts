import { useMemo, useSyncExternalStore } from 'react'
import type { ReviewAlert } from '@/lib/queries'

/**
 * Review attack alerts dismissed in this browser, by app and week, so a new week can alert
 * again. Shared by the banner on Reviews and the sign beside Reviews in the sidebar: dismissing
 * one clears the other, here and in the browser's other tabs.
 */
const KEY = 'apphq:review-alerts-dismissed'

export const alertKey = (alert: ReviewAlert) => `${alert.appId}:${alert.window.from}`

const listeners = new Set<() => void>()

function read(): string {
  try {
    return localStorage.getItem(KEY) ?? '[]'
  } catch {
    return '[]'
  }
}

function parse(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]')
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Another tab dismissing an alert clears it here too.
  const onStorage = (event: StorageEvent) => event.key === KEY && listener()
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function dismissAlert(alert: ReviewAlert) {
  const next = [...parse(read()), alertKey(alert)].slice(-50)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage can be off (a private window); the alert then comes back on the next visit.
  }
  for (const listener of listeners) listener()
}

/**
 * The alerts not dismissed in this browser. None on the server, which cannot know what was
 * dismissed, so a dismissed alert never flashes before hydration.
 */
export function useVisibleAlerts(alerts: ReviewAlert[]): ReviewAlert[] {
  const raw = useSyncExternalStore(subscribe, read, () => null)
  return useMemo(() => {
    if (raw === null) return []
    const dismissed = parse(raw)
    return alerts.filter((alert) => !dismissed.includes(alertKey(alert)))
  }, [alerts, raw])
}
