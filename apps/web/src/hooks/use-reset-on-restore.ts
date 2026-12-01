import { useEffect, useRef } from 'react'

/**
 * Calls `reset` whenever the page comes back from the browser's back/forward cache. Returns the
 * cleanup that stops listening.
 */
export function onRestoredFromCache(target: EventTarget, reset: () => void): () => void {
  const listener = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) reset()
  }
  target.addEventListener('pageshow', listener)
  return () => target.removeEventListener('pageshow', listener)
}

/**
 * For a button that sends the whole page to a provider (Google, Facebook, TikTok…). Pressing
 * Back there restores this page as it was left, spinner included, because the browser keeps it
 * in its back/forward cache with React's state frozen. `reset` puts the button back.
 */
export function useResetOnRestore(reset: () => void) {
  const latest = useRef(reset)
  latest.current = reset
  useEffect(() => onRestoredFromCache(window, () => latest.current()), [])
}
