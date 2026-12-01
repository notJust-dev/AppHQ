import { useSyncExternalStore } from 'react'

/**
 * Whether the recap cards leave the apps' names out ("App 1", "App 2"), for sharing the numbers
 * without saying which apps they are. Kept in this browser only, like the theme and privacy mode.
 */
const KEY = 'recap-hide-app-names'

const listeners = new Set<() => void>()

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === 'on'
  } catch {
    // Storage can be off (a private window): the choice then lasts for this page only.
    return false
  }
}

let chosenHere: boolean | null = null

export function setHideAppNames(on: boolean) {
  chosenHere = on
  try {
    if (on) localStorage.setItem(KEY, 'on')
    else localStorage.removeItem(KEY)
  } catch {
    // As above: for this page only.
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Whether the names are hidden, or null while that isn't known: the server cannot know, so until
 * hydration the page holds back whatever names an app, and no name shows even for a moment.
 */
export function useHideAppNames(): boolean | null {
  return useSyncExternalStore<boolean | null>(
    subscribe,
    () => chosenHere ?? stored(),
    () => null,
  )
}
