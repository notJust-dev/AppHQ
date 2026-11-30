import { and, eq, inArray } from 'drizzle-orm'
import { withStatus, type AccessStatus } from '../connectors/access.js'
import { MetaError, createMetaClient } from '../connectors/meta/client.js'
import { FACEBOOK, INSTAGRAM, metaConfig } from '../connectors/meta/config.js'
import { tokenFallback } from '../connectors/meta/instagram-connector.js'
import { RevenueCatError, createRevenueCatClient } from '../connectors/revenuecat/client.js'
import { REVENUECAT } from '../connectors/revenuecat/connector.js'
import { TikTokError, createTikTokClient } from '../connectors/tiktok/client.js'
import { TIKTOK, tiktokConfig } from '../connectors/tiktok/config.js'
import { tokenKeeper } from '../connectors/tiktok/connector.js'
import { YouTubeError, createYouTubeClient } from '../connectors/youtube/client.js'
import { YOUTUBE, youtubeConfig } from '../connectors/youtube/config.js'
import { accessToken, refreshStoredVideos } from '../connectors/youtube/connector.js'
import { connections, type Connection } from '../db/schema.js'
import type { Secrets } from '../lib/crypto.js'
import { todayUtc } from '../lib/dates.js'
import type { Logger } from '../lib/logger.js'
import type { Scope } from '../organizations/scope.js'

/**
 * The sources that are read only while an account is linked to an app (`scope: 'app'` in their
 * connectors). An account that is not linked is never synced, so without this check nothing would
 * notice that its access is gone. The other sources are read whole on every sync.
 */
export const CHECKED_PROVIDERS = [YOUTUBE, TIKTOK, FACEBOOK, INSTAGRAM, REVENUECAT] as const

/** An account the sync read successfully this recently needs no check. */
const READ_WITHIN_MS = 24 * 3_600_000

export interface AccessCheckDeps {
  log: Logger
  secrets: Secrets
  fetch?: typeof fetch
  env?: NodeJS.ProcessEnv
  /** Replaced in tests so rate-limit retries do not actually wait. */
  sleep?: (ms: number) => Promise<void>
}

/** What the check found: whether access works, is gone, or could not be told; null when it was not checked. */
export type CheckResult = AccessStatus | null

/**
 * Asks the provider, with one cheap call, whether each connected account of the checked sources
 * still works, and records the answer in `status` as the connectors do. Only the providers' own
 * "the authorisation is gone" answers (each client's `isAuthProblem`) count as lost; any other
 * failure is `error`, and an account already found lost stays lost on one. An account the sync
 * read successfully in the last day is skipped, and so is a source the API is not set up for.
 *
 * Accounts that already lost access are asked again too: if it works after all, the loss is
 * cleared and nothing is deleted.
 */
export async function checkAccess(deps: AccessCheckDeps, scope: Scope, now: Date): Promise<Map<string, CheckResult>> {
  const accounts = await scope.run((db) =>
    db
      .select()
      .from(connections)
      .where(and(eq(connections.organizationId, scope.organizationId), inArray(connections.provider, [...CHECKED_PROVIDERS]))),
  )
  const results = new Map<string, CheckResult>()
  for (const account of accounts) {
    const readRecently =
      account.status === 'ok' && account.lastSyncedAt !== null && now.getTime() - account.lastSyncedAt.getTime() < READ_WITHIN_MS
    if (readRecently) {
      results.set(account.id, null)
      continue
    }
    results.set(account.id, await checkOne(deps, scope, account, now))
  }
  return results
}

async function checkOne(deps: AccessCheckDeps, scope: Scope, account: Connection, now: Date): Promise<CheckResult> {
  let found: AccessStatus
  try {
    const checked = await ask(deps, scope, account, now)
    if (!checked) return null
    found = 'ok'
  } catch (err) {
    found = isAuthProblem(err) ? 'needs_reauth' : 'error'
    if (found === 'error') {
      // The reason may hold a provider's words; no account names, which the log never gets.
      deps.log.warn(`access check: ${account.provider} could not be checked: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  // A failure that says nothing about access leaves an account already found lost as it is.
  const status: AccessStatus = found === 'error' && account.status === 'needs_reauth' ? 'needs_reauth' : found
  await scope.run((db) =>
    db
      .update(connections)
      .set({ ...withStatus(status, now), updatedAt: now })
      .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.id, account.id))),
  )
  return found
}

const isAuthProblem = (err: unknown) =>
  (err instanceof YouTubeError || err instanceof TikTokError || err instanceof MetaError || err instanceof RevenueCatError) &&
  err.isAuthProblem

/**
 * The one call per provider. Resolves true when the account works, false when it cannot be
 * checked here (the source is not set up on this API), and throws what the provider answered
 * otherwise.
 */
async function ask(deps: AccessCheckDeps, scope: Scope, account: Connection, now: Date): Promise<boolean> {
  const { secrets } = deps
  switch (account.provider) {
    case YOUTUBE: {
      const config = youtubeConfig(deps.env)
      if (!config) return false
      const client = createYouTubeClient({ config, fetch: deps.fetch })
      const token = await accessToken(scope, secrets, client, account, now)
      // Stored videos due for their weekly reading are read again, which also proves the token
      // (YouTube asks for that at least every 30 days). With none due, the channel itself is asked.
      const { asked, removed } = await refreshStoredVideos(scope, { client, token, connectionId: account.id, today: todayUtc(now), now })
      if (removed > 0) deps.log.info(`access check: removed ${removed} YouTube videos that no longer exist`)
      if (asked === 0) await client.myChannel(token)
      return true
    }
    case TIKTOK: {
      const config = tiktokConfig(deps.env)
      if (!config) return false
      const client = createTikTokClient({ config, fetch: deps.fetch, sleep: deps.sleep, now: () => now })
      const keeper = tokenKeeper({ scope, secrets, client, now: () => now, connection: account })
      const scopes = (account.scopes ?? '').split(',').filter(Boolean)
      await keeper.use((token) => client.getUser(token, scopes))
      return true
    }
    case FACEBOOK: {
      const config = metaConfig(deps.env)
      if (!config) return false
      if (!account.accessTokenEnc) throw new MetaError(400, 190, undefined, 'No Page token is stored')
      await createMetaClient({ config, fetch: deps.fetch }).page(secrets.decrypt(account.accessTokenEnc), account.externalAccountId ?? '')
      return true
    }
    case INSTAGRAM: {
      const config = metaConfig(deps.env)
      if (!config) return false
      if (!account.accessTokenEnc) throw new MetaError(400, 190, undefined, 'No Instagram token is stored')
      const client = createMetaClient({ config, fetch: deps.fetch })
      // The same tokens, in the same order, as the connector reads it with.
      const call = tokenFallback([
        ...new Set([
          secrets.decrypt(account.accessTokenEnc),
          ...(account.refreshTokenEnc ? [secrets.decrypt(account.refreshTokenEnc)] : []),
        ]),
      ])
      await call((token) => client.instagramAccount(token, account.externalAccountId ?? ''))
      return true
    }
    case REVENUECAT: {
      if (!account.accessTokenEnc) throw new RevenueCatError(401, undefined, 'No RevenueCat key is stored')
      // The call connecting the key made; a key RevenueCat no longer accepts fails it.
      await createRevenueCatClient({ apiKey: secrets.decrypt(account.accessTokenEnc), fetch: deps.fetch, sleep: deps.sleep }).listProjects()
      return true
    }
    default:
      return false
  }
}
