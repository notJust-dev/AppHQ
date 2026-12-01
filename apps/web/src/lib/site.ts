import { useLoaderData } from '@tanstack/react-router'
import { getSiteConfigFn } from '@/fns/site'
import type { SiteConfig } from '@/server/site'

export type { SiteConfig }

let cached: Promise<SiteConfig> | undefined

/**
 * The server's site configuration (see server/site.ts), for a route's `beforeLoad`. It can't
 * change while the server runs, so the browser asks once; a failed request is asked again.
 */
export function loadSite(): Promise<SiteConfig> {
  if (typeof window === 'undefined') return getSiteConfigFn()
  cached ??= getSiteConfigFn().catch((error: unknown) => {
    cached = undefined
    throw error
  })
  return cached
}

/** The site configuration in a component; the root route loads it with the first page. */
export function useSite(): SiteConfig {
  return useLoaderData({ from: '__root__', select: (data) => data.site })
}
