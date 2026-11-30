import { and, eq, inArray, isNull, ne, notInArray, or } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { ASSET_KINDS } from '../assets/kinds.js'
import { APP_STORE } from '../connectors/app-store/connector.js'
import { GOOGLE_PLAY } from '../connectors/google-play/connector.js'
import { createMetaClient, type MetaClient } from '../connectors/meta/client.js'
import { FACEBOOK, INSTAGRAM, META_PROVIDERS, metaConfig } from '../connectors/meta/config.js'
import { createTikTokClient } from '../connectors/tiktok/client.js'
import { TIKTOK, tiktokConfig } from '../connectors/tiktok/config.js'
import { createYouTubeClient } from '../connectors/youtube/client.js'
import { YOUTUBE, youtubeConfig } from '../connectors/youtube/config.js'
import { apps, assets, connections, metricDaily, posts, reviews, syncRuns, type Connection } from '../db/schema.js'
import type { Secrets } from '../lib/crypto.js'
import type { Scope } from '../organizations/scope.js'
import { ConnectInputError } from './errors.js'

/**
 * What became of AppHQ's access at the provider:
 * - `revoked`: the provider confirmed it.
 * - `unconfirmed`: the revocation failed or could not be tried (the account had already lost
 *   access, the provider was down, the app is no longer set up, or there is no call for it), so
 *   the person should remove AppHQ's access on the provider's side.
 * - `kept`: Facebook and Instagram only. Another Page or account here may come from the same
 *   sign-in and still needs it; it is revoked with the last one.
 * - `none`: a key (App Store, Google Play, RevenueCat, Search Console). There is nothing to revoke.
 */
export type Revocation = 'revoked' | 'unconfirmed' | 'kept' | 'none'

export interface DisconnectResult {
  provider: string
  displayName: string | null
  revocation: Revocation
}

type Deps = Scope & { secrets: Secrets; fetch?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => Date }

/** A TikTok access token this close to expiring is refreshed before it is used. */
const REFRESH_MARGIN_MS = 60_000

/**
 * Disconnects one connected account: takes back AppHQ's access at the provider, then deletes
 * everything stored that was read through it. The revocation is best effort and never stops the
 * deletion; the result says whether the provider confirmed it.
 *
 * Its apps stay: an app is the person's own grouping. Other accounts on the same apps keep their
 * data, and nothing outside the scope's organization is read or touched.
 */
export async function disconnectAccount(deps: Deps, connectionId: string): Promise<DisconnectResult> {
  const { organizationId } = deps
  const [connection] = await deps.run((db) =>
    db
      .select()
      .from(connections)
      .where(and(eq(connections.organizationId, organizationId), eq(connections.id, connectionId)))
      .limit(1),
  )
  if (!connection) throw new ConnectInputError('That account is no longer connected. Reload the page.')

  // Asked of the provider before anything is deleted: it needs the stored credentials.
  const revocation = await revoke(deps, connection).catch((): Revocation => 'unconfirmed')
  await deleteAccountData(deps, connection)
  return { provider: connection.provider, displayName: connection.displayName, revocation }
}

/**
 * Deletes, in one unit of work, the account's credentials and what was read through it, in two
 * steps.
 *
 * First, always, what can be tied to this account, on whichever app it sits, demo or not:
 *
 * - its `connections` row and its `assets`;
 * - social accounts: its posts (their snapshots go with them), its daily numbers (they go with the
 *   connection), and the combined rows of its source on the apps it fed. Those were stored before
 *   numbers were kept per account, as the sum of the app's accounts, so they hold its numbers too;
 * - keys: the daily numbers of the source on the apps its assets belong to, which carry no
 *   account, and for the App Store and Google Play those apps' reviews;
 * - the source's sync runs on those apps, and the ones of the whole account, whose messages can
 *   name the account.
 *
 * Then, when it is the organization's last connection of its provider, everything left of that
 * source on apps that are not demo apps goes too: its daily numbers, reviews, sync runs and posts.
 * Rows can stay behind on an app an asset was taken off, and with no account left they can only
 * have come from this one. The App Store, Google Play and Search Console have one connection per
 * organization, so for them that is always the case. Demo apps are left out of this sweep only, so
 * generated demo numbers that no account fed stay.
 *
 * Also used without a revocation, for a YouTube channel whose access stayed lost (see
 * sync/housekeeping.ts).
 */
export async function deleteAccountData(scope: Scope, connection: Connection) {
  const { organizationId } = scope
  const source = connection.provider
  const social = Object.values(ASSET_KINDS).some((kind) => kind.provider === source && kind.social)
  const store = source === APP_STORE || source === GOOGLE_PLAY
  const own = (table: { organizationId: AnyPgColumn }) => eq(table.organizationId, organizationId)

  await scope.run(async (tx) => {
    const [another] = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(and(own(connections), eq(connections.provider, source), ne(connections.id, connection.id)))
      .limit(1)

    // Step 1: what can be tied to this account, on any app, demo or not.
    const appIds = new Set<string>()
    const fed = await tx
      .select({ appId: assets.appId })
      .from(assets)
      .where(and(own(assets), eq(assets.connectionId, connection.id)))
    for (const asset of fed) if (asset.appId) appIds.add(asset.appId)

    if (social) {
      // Its own rows can wait on an app it was taken off (see moveAccountNumbers); sums there
      // count it too.
      const held = await tx
        .selectDistinct({ appId: metricDaily.appId })
        .from(metricDaily)
        .where(and(own(metricDaily), eq(metricDaily.connectionId, connection.id)))
      for (const row of held) appIds.add(row.appId)
      await tx.delete(posts).where(and(own(posts), eq(posts.connectionId, connection.id)))
    }

    const fedApps = [...appIds]
    if (fedApps.length > 0) {
      // Only rows without an account: another account's own rows on the same app stay.
      await tx
        .delete(metricDaily)
        .where(and(own(metricDaily), eq(metricDaily.source, source), inArray(metricDaily.appId, fedApps), isNull(metricDaily.connectionId)))
      if (store) await tx.delete(reviews).where(and(own(reviews), eq(reviews.store, source), inArray(reviews.appId, fedApps)))
    }
    await tx
      .delete(syncRuns)
      .where(
        and(
          own(syncRuns),
          eq(syncRuns.source, source),
          fedApps.length > 0 ? or(isNull(syncRuns.appId), inArray(syncRuns.appId, fedApps)) : isNull(syncRuns.appId),
        ),
      )

    // Step 2: with no other account of the provider left, whatever remains of the source outside
    // demo apps can only have come from this one.
    if (!another) {
      const demo = tx.select({ id: apps.id }).from(apps).where(and(own(apps), eq(apps.demo, true)))
      const notDemo = (column: AnyPgColumn) => notInArray(column, demo)
      await tx.delete(metricDaily).where(and(own(metricDaily), eq(metricDaily.source, source), notDemo(metricDaily.appId)))
      await tx.delete(posts).where(and(own(posts), eq(posts.platform, source), notDemo(posts.appId)))
      if (store) await tx.delete(reviews).where(and(own(reviews), eq(reviews.store, source), notDemo(reviews.appId)))
      await tx
        .delete(syncRuns)
        .where(and(own(syncRuns), eq(syncRuns.source, source), or(isNull(syncRuns.appId), notDemo(syncRuns.appId))))
    }

    await tx.delete(assets).where(and(own(assets), eq(assets.connectionId, connection.id)))
    // Its own daily numbers go with it (the foreign key cascades).
    await tx.delete(connections).where(and(own(connections), eq(connections.id, connection.id)))
  })
}

/**
 * Takes back AppHQ's access to every one of these accounts, for deleting the organization that
 * holds them all: best effort, one at a time, and never throws. Unlike a single disconnect,
 * nothing of the organization stays to need a Facebook grant, so each Facebook sign-in is revoked
 * once: a row from a sign-in already revoked is `kept`. When it can't be told whether two rows
 * share a sign-in, both are tried.
 */
export async function revokeEvery(deps: Deps, rows: Connection[]): Promise<DisconnectResult[]> {
  const config = metaConfig(deps.env)
  const client = config ? createMetaClient({ config, fetch: deps.fetch }) : null
  const revokedMeta: MetaSignIn[] = []
  const results: DisconnectResult[] = []
  for (const row of rows) {
    let revocation: Revocation
    try {
      if (row.provider === FACEBOOK || row.provider === INSTAGRAM) {
        const target = await signInOf(deps, client, row)
        if (revokedMeta.some((done) => sameSignIn(target, done) === true)) {
          revocation = 'kept'
        } else {
          revocation = await revokeMetaSignIn(client, row, target)
          if (revocation === 'revoked') revokedMeta.push(target)
        }
      } else {
        revocation = await revoke(deps, row)
      }
    } catch {
      revocation = 'unconfirmed'
    }
    results.push({ provider: row.provider, displayName: row.displayName, revocation })
  }
  return results
}

/** Asks the provider to take back AppHQ's access; throws when it fails. */
async function revoke(deps: Deps, connection: Connection): Promise<Revocation> {
  switch (connection.provider) {
    case YOUTUBE:
      return revokeYouTube(deps, connection)
    case TIKTOK:
      return revokeTikTok(deps, connection)
    case FACEBOOK:
    case INSTAGRAM:
      return revokeMeta(deps, connection)
    default:
      return 'none'
  }
}

/** An account that already lost access has nothing left to revoke with. */
const lost = (connection: Connection) => connection.status === 'needs_reauth'

async function revokeYouTube(deps: Deps, connection: Connection): Promise<Revocation> {
  const config = youtubeConfig(deps.env)
  if (lost(connection) || !config || !connection.refreshTokenEnc) return 'unconfirmed'
  // Google revokes the person's whole grant to this OAuth client, not this channel's alone. The
  // same channel connected in another organization rests on that grant too, and has to be
  // connected again there.
  await createYouTubeClient({ config, fetch: deps.fetch }).revoke(deps.secrets.decrypt(connection.refreshTokenEnc))
  return 'revoked'
}

async function revokeTikTok(deps: Deps, connection: Connection): Promise<Revocation> {
  const config = tiktokConfig(deps.env)
  if (lost(connection) || !config) return 'unconfirmed'
  const client = createTikTokClient({ config, fetch: deps.fetch })
  const now = (deps.now ?? (() => new Date()))().getTime()
  // TikTok revokes with an access token, which lasts two hours. The refresh replaces the stored
  // refresh token, which is not saved: the row is deleted next either way.
  let accessToken: string | null = null
  if (connection.accessTokenEnc && (connection.expiresAt?.getTime() ?? 0) - now > REFRESH_MARGIN_MS) {
    accessToken = deps.secrets.decrypt(connection.accessTokenEnc)
  } else if (connection.refreshTokenEnc) {
    accessToken = (await client.refresh(deps.secrets.decrypt(connection.refreshTokenEnc))).accessToken
  }
  if (!accessToken) return 'unconfirmed'
  await client.revoke(accessToken)
  return 'revoked'
}

/** Who a Facebook Page or Instagram account was signed in through, as far as can be told. */
interface MetaSignIn {
  /** The person's (or system user's) id at Meta. */
  userId: string | null
  /** The sign-in's own user token, which Instagram rows keep; Facebook rows keep a Page token. */
  token: string | null
  systemUser: boolean
}

type Details = { metaUserId?: unknown; systemUser?: unknown }

/**
 * Sign-ins since disconnecting existed record the person's id in `details` (see connectMeta). For
 * older rows it is asked of Meta from the stored token, and Instagram rows also keep the sign-in
 * token itself, which two rows of one sign-in share.
 */
async function signInOf(deps: Deps, client: MetaClient | null, row: Connection): Promise<MetaSignIn> {
  const details = (row.details && typeof row.details === 'object' ? row.details : {}) as Details
  const decrypt = (value: string | null) => {
    if (!value) return null
    try {
      return deps.secrets.decrypt(value)
    } catch {
      return null
    }
  }
  const token = row.provider === INSTAGRAM ? decrypt(row.refreshTokenEnc) : null
  let userId = typeof details.metaUserId === 'string' && details.metaUserId ? details.metaUserId : null
  if (!userId && client) {
    const stored = token ?? decrypt(row.accessTokenEnc)
    if (stored) userId = (await client.debugToken(stored).catch(() => null))?.user_id ?? null
  }
  // Before it was recorded: a system user's token is the one without an expiry.
  const systemUser =
    typeof details.systemUser === 'boolean' ? details.systemUser : row.provider === INSTAGRAM && row.expiresAt === null
  return { userId, token, systemUser }
}

/** Whether two rows come from one person's sign-in; null when it cannot be told. */
function sameSignIn(a: MetaSignIn, b: MetaSignIn): boolean | null {
  if (a.userId && b.userId) return a.userId === b.userId
  if (a.token && b.token) return a.token === b.token
  return null
}

/**
 * Meta's grant is the person's, for every Page and account they shared, so it is revoked only
 * with the last row of this organization that rests on it. When it is unclear whether another
 * row does, it stays: revoking would cut that one off.
 *
 * As with Google, revoking ends the person's grant everywhere, so the same Pages connected in
 * another organization have to be connected again there.
 */
async function revokeMeta(deps: Deps, connection: Connection): Promise<Revocation> {
  const config = metaConfig(deps.env)
  const client = config ? createMetaClient({ config, fetch: deps.fetch }) : null
  const target = await signInOf(deps, client, connection)

  const others = await deps.run((db) =>
    db
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.organizationId, deps.organizationId),
          inArray(connections.provider, [...META_PROVIDERS]),
          ne(connections.id, connection.id),
        ),
      ),
  )
  for (const other of others) {
    if (sameSignIn(target, await signInOf(deps, client, other)) !== false) return 'kept'
  }
  return revokeMetaSignIn(client, connection, target)
}

/** Ends one Facebook sign-in's grant, through the row given; throws when it fails. */
async function revokeMetaSignIn(client: MetaClient | null, connection: Connection, target: MetaSignIn): Promise<Revocation> {
  // A business's system-user token has no documented call that revokes it.
  if (lost(connection) || !client || target.systemUser) return 'unconfirmed'
  if (target.token) {
    try {
      await client.revokePermissions({ userToken: target.token })
      return 'revoked'
    } catch (err) {
      // The sign-in token may have expired; the app's own token can still do it by id.
      if (!target.userId) throw err
    }
  }
  if (!target.userId) return 'unconfirmed'
  await client.revokePermissions({ userId: target.userId })
  return 'revoked'
}
