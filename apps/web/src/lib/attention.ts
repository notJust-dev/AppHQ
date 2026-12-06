import { formatCount, formatDate } from './format'
import type { AccountFamily, Asset } from './queries'

/**
 * What in Settings needs the person: apps and projects an integration found that are new, and
 * integrations whose connection stopped working. The sidebar's Settings item, the Settings tabs
 * and the Overview banner all count from here (through `useAttention`), so they agree with each
 * other and with the pages.
 */

/** What can start an app of its own: store apps and RevenueCat projects. */
export const STARTS_APP = new Set(['ios_app', 'android_app', 'revenuecat_project'])

/**
 * Found by an integration, in no app, and not seen yet (`ignored`): the store apps and projects
 * the Add app page marks as new. Social accounts and websites are never new: they promote or
 * belong to an app, and are picked from its page.
 */
export const newAssets = <T extends Pick<Asset, 'appId' | 'ignored' | 'kind'>>(assets: T[]): T[] =>
  assets.filter((asset) => asset.appId === null && !asset.ignored && STARTS_APP.has(asset.kind))

type Connection = Pick<AccountFamily['accounts'][number], 'provider' | 'status' | 'expiresAt'>

/**
 * Since when an account's access is lost, while it is, and for a YouTube channel the day its data
 * will be deleted unless it is connected again (the API works the day out). Null for an account
 * whose access works.
 */
export function accessLostLine(account: Pick<AccountFamily['accounts'][number], 'accessLostAt' | 'deletesAt'>): string | null {
  if (!account.accessLostAt) return null
  const since = `Access lost since ${formatDate(account.accessLostAt)}.`
  return account.deletesAt ? `${since} Its data will be deleted on ${formatDate(account.deletesAt)} unless it is connected again.` : since
}

/**
 * Whether a connection stopped working: its key or sign-in was refused, or its last sync failed
 * (the API's status), or it is an Instagram sign-in past its end. Instagram cannot renew itself,
 * and the API only marks it once a sync has tried. Other expiry dates are of access tokens that
 * renew on their own.
 */
export function isBroken(connection: Connection, now = Date.now()): boolean {
  if (connection.status !== 'ok') return true
  return connection.provider === 'instagram' && connection.expiresAt !== null && Date.parse(connection.expiresAt) <= now
}

/**
 * The integrations with a connection that stopped working. Counted by integration, not by
 * connection: one Facebook sign-in brings many Pages, and is mended once.
 */
export const brokenIntegrations = (
  families: { family: AccountFamily['family']; accounts: Connection[] }[],
  now = Date.now(),
): AccountFamily['family'][] =>
  families.filter((family) => family.accounts.some((account) => isBroken(account, now))).map((family) => family.family)

const STORE_APPS = new Set(['ios_app', 'android_app'])

/** "3 new apps found": how many are new, named by what they are. */
export function foundLine(found: Pick<Asset, 'kind'>[]): string {
  const count = found.length
  const [one, many] = found.every((asset) => STORE_APPS.has(asset.kind))
    ? ['app', 'apps']
    : found.every((asset) => asset.kind === 'revenuecat_project')
      ? ['RevenueCat project', 'RevenueCat projects']
      : ['app or project', 'apps and projects']
  return `${formatCount(count)} new ${count === 1 ? one : many} found`
}
