import { asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { readAnalyticsState } from '../connectors/app-store/analytics.js'
import { appStoreAccountName } from '../connectors/app-store/connector.js'
import { readReviewsState } from '../connectors/app-store/reviews.js'
import { deletionDue } from '../connectors/access.js'
import { YOUTUBE } from '../connectors/youtube/config.js'
import { assets, connections } from '../db/schema.js'
import { defineQuery } from './define.js'

/** Sources as people know them: Facebook and Instagram arrive through one Meta sign-in. */
export const ACCOUNT_FAMILIES = ['app_store', 'google_play', 'revenuecat', 'meta', 'tiktok', 'youtube', 'search_console'] as const
export type AccountFamily = (typeof ACCOUNT_FAMILIES)[number]

/** What can start an app of its own: store apps and RevenueCat projects. Only these are ever new. */
const STARTS_APP = new Set(['ios_app', 'android_app', 'revenuecat_project'])

const familyOf = (provider: string): AccountFamily | null =>
  provider === 'facebook' || provider === 'instagram'
    ? 'meta'
    : (ACCOUNT_FAMILIES as readonly string[]).includes(provider)
      ? (provider as AccountFamily)
      : null

export const listAccounts = defineQuery({
  name: 'list_accounts',
  description:
    'The connected accounts, grouped by source (App Store Connect, Google Play, RevenueCat, ' +
    'Meta for Facebook and Instagram, TikTok, YouTube, Google Search Console): each sign-in or key with its state, when it last ' +
    'synced and when it expires, since when its access is lost if it is (and for a YouTube channel ' +
    'when its data will be deleted unless it is connected again), a note when it needs the person (an App Store key that may not ' +
    'start analytics reports, say, with the apps whose page views are off), and how many assets the source found, how many belong to an ' +
    'app, and how many store apps and projects are new (found, not tracked and not seen yet).',
  input: z.void(),
  async handler(scope) {
    return scope.run(async (db) => {
      const { organizationId } = scope
      // Never the token columns: credentials do not leave the API.
      const [rows, assetRows] = await Promise.all([
        db
          .select({
            id: connections.id,
            provider: connections.provider,
            externalAccountId: connections.externalAccountId,
            displayName: connections.displayName,
            status: connections.status,
            accessLostAt: connections.accessLostAt,
            lastSyncedAt: connections.lastSyncedAt,
            expiresAt: connections.expiresAt,
            scopes: connections.scopes,
            details: connections.details,
          })
          .from(connections)
          .where(eq(connections.organizationId, organizationId))
          .orderBy(asc(connections.provider), asc(connections.displayName)),
        db
          .select({
            connectionId: assets.connectionId,
            appId: assets.appId,
            ignored: assets.ignored,
            kind: assets.kind,
            externalId: assets.externalId,
            name: assets.name,
          })
          .from(assets)
          .where(eq(assets.organizationId, organizationId)),
      ])

      return ACCOUNT_FAMILIES.map((family) => {
        const accounts = rows.filter((row) => familyOf(row.provider) === family)
        const ids = new Set(accounts.map((account) => account.id))
        const found = assetRows.filter((asset) => asset.connectionId !== null && ids.has(asset.connectionId))
        return {
          family,
          accounts: accounts.map(({ details, accessLostAt, ...account }) => {
            const lostAt = account.status === 'needs_reauth' ? accessLostAt : null
            return {
              ...account,
              // An App Store account is named after its vendor number until a report gives the seller name.
              displayName:
                account.provider === 'app_store'
                  ? appStoreAccountName(account.displayName, account.externalAccountId)
                  : account.displayName,
              /** Something about the account the person should act on, in their words. */
              note: noteFor(account.provider, details),
              /**
               * App Store only: tracked apps whose store page views and impressions are not started,
               * because the key may not ask Apple; an Admin key starts them once.
               */
              reportsMissing:
                account.provider === 'app_store'
                  ? readAnalyticsState(details).missing.map((appleId) => ({
                      appleId,
                      name:
                        found.find((asset) => asset.connectionId === account.id && asset.kind === 'ios_app' && asset.externalId === appleId)
                          ?.name ?? appleId,
                    }))
                  : [],
              scopes: account.scopes ? account.scopes.split(',') : null,
              lastSyncedAt: account.lastSyncedAt?.toISOString() ?? null,
              expiresAt: account.expiresAt?.toISOString() ?? null,
              /** Since when its access is lost, while it is. */
              accessLostAt: lostAt?.toISOString() ?? null,
              /** A YouTube channel's data is deleted then, unless it is connected again (see sync/housekeeping.ts). */
              deletesAt: lostAt && account.provider === YOUTUBE ? deletionDue(lostAt).toISOString() : null,
            }
          }),
          assets: {
            total: found.length,
            linked: found.filter((asset) => asset.appId !== null).length,
            /** Store apps and projects found, not tracked and not seen yet. Social accounts and websites are never new. */
            newlyFound: found.filter((asset) => asset.appId === null && !asset.ignored && STARTS_APP.has(asset.kind)).length,
          },
        }
      })
    })
  },
})

function noteFor(provider: string, details: unknown): string | null {
  if (provider !== 'app_store') return null
  const notes: string[] = []
  const missing = readAnalyticsState(details).missing.length
  if (missing > 0) {
    notes.push(
      `Store page views and impressions are off for ${missing === 1 ? 'one app' : `${missing} apps`}: ` +
        'Apple needs an Admin key once to start them.',
    )
  }
  if (readReviewsState(details)?.access === 'forbidden') {
    notes.push('This key may not read customer reviews. Connect a key that also has the Customer Support role.')
  }
  return notes.length > 0 ? notes.join(' ') : null
}
