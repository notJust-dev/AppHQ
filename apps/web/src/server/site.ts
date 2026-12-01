/**
 * What this server shows to people who aren't signed in. AppHQ is both a hosted product, at
 * apphq.io, and software anyone can run; the landing page, the waitlist and the privacy policy
 * and terms in this repository belong to the hosted product only, so a copy someone else runs
 * never shows another operator's legal pages or collects sign-ups for them.
 *
 * - `APPHQ_HOSTED=true` turns on the landing page, the waitlist and the built-in `/privacy` and
 *   `/terms` pages. Off unless set.
 * - `PRIVACY_URL` and `TERMS_URL` point the legal links (the page footer and the line under the
 *   sign-in forms) at the operator's own pages. On the hosted instance they default to the
 *   built-in pages. With neither, the links aren't shown.
 */
export type SiteConfig = {
  hosted: boolean
  privacyUrl: string | null
  termsUrl: string | null
}

type Env = Record<string, string | undefined>

/** Reads the configuration from the environment. Pure, so it can be tested. */
export function readSiteConfig(env: Env): SiteConfig {
  const hosted = ['true', '1'].includes(env.APPHQ_HOSTED?.trim().toLowerCase() ?? '')
  return {
    hosted,
    privacyUrl: webAddress(env.PRIVACY_URL) ?? (hosted ? '/privacy' : null),
    termsUrl: webAddress(env.TERMS_URL) ?? (hosted ? '/terms' : null),
  }
}

export function siteConfig(): SiteConfig {
  return readSiteConfig(process.env)
}

/** An http(s) address, or null for anything else, so a typo can't become a `javascript:` link. */
function webAddress(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}
