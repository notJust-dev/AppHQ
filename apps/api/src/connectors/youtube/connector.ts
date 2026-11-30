import { and, eq, inArray, lt } from 'drizzle-orm'
import { linkedAssets } from '../../assets/store.js'
import type { Scope } from '../../organizations/scope.js'
import { connections, posts, type Connection, type NewMetric } from '../../db/schema.js'
import type { Secrets } from '../../lib/crypto.js'
import { addDays, parseIsoDate, todayUtc, type IsoDate } from '../../lib/dates.js'
import { upsertMetrics } from '../../metrics/upsert.js'
import { savePosts, type PostReading } from '../../posts/save.js'
import { withStatus } from '../access.js'
import type { AppConnector } from '../types.js'
import { VIDEO_BATCH, YouTubeError, createYouTubeClient, type YouTubeClient, type YouTubeVideo } from './client.js'
import { YOUTUBE, requireYouTubeConfig, youtubeConfig } from './config.js'

/** How far back videos are listed for the Social page and the app's posts. */
const POST_HISTORY_DAYS = 365

/** The YouTube channels linked to an app, as their connection rows (tokens, state). */
const channelConnections = (scope: Scope, appId: string) =>
  linkedAssets(scope, 'youtube_channel', appId).then((rows) => rows.flatMap((row) => (row.connection ? [row.connection] : [])))

/**
 * A working access token: the stored one while it lasts, a refreshed one after that, saved in a
 * unit of work of its own as soon as Google returns it.
 * Google access tokens last an hour; the refresh token lasts until access is withdrawn.
 */
export async function accessToken(scope: Scope, secrets: Secrets, client: YouTubeClient, connection: Connection, now: Date) {
  const fresh = connection.expiresAt && connection.expiresAt.getTime() - 60_000 > now.getTime()
  if (fresh && connection.accessTokenEnc) return secrets.decrypt(connection.accessTokenEnc)
  if (!connection.refreshTokenEnc) throw new YouTubeError(401, 'invalid_grant', 'No refresh token is stored')
  const tokens = await client.refresh(secrets.decrypt(connection.refreshTokenEnc))
  await scope.run((db) =>
    db
      .update(connections)
      .set({
        accessTokenEnc: secrets.encrypt(tokens.access_token),
        expiresAt: new Date(now.getTime() + (tokens.expires_in ?? 3600) * 1000),
        updatedAt: now,
      })
      .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.id, connection.id))),
  )
  return tokens.access_token
}

const postReading = (video: YouTubeVideo, appId: string, connectionId: string): PostReading => ({
  platform: YOUTUBE,
  externalId: video.id,
  appId,
  connectionId,
  url: `https://www.youtube.com/watch?v=${video.id}`,
  caption: video.title,
  publishedAt: video.publishedAt,
  durationSeconds: video.durationSeconds,
  views: video.views,
  likes: video.likes,
  comments: video.comments,
  shares: 0,
})

/**
 * A stored video the listing did not return is read again once its entry is this old. YouTube's
 * policies allow 30 days; a week finds a deleted video well inside that without reading, and
 * snapshotting, every old video on every sync.
 */
export const RECHECK_AFTER_DAYS = 7

/**
 * Reads stored videos of a channel again by id, 50 to a call: those not in `skip` (just read)
 * whose entry was last updated more than `RECHECK_AFTER_DAYS` ago. A video YouTube still returns
 * gets its new title and totals as today's snapshot; one it leaves out of a whole answer no longer
 * exists, and its entry is deleted with its history (the snapshots go with it). An error stops it
 * before anything more is changed, and deletes nothing. The channel's daily numbers are never
 * touched here.
 *
 * A deleted video drops out of the listing and its entry stops being updated, so it is found
 * within a week, inside or outside the listing's year. This runs with every sync of the channel,
 * and daily otherwise (see sync/housekeeping.ts).
 */
export async function refreshStoredVideos(
  scope: Scope,
  input: {
    client: YouTubeClient
    token: string
    connectionId: string
    today: IsoDate
    now: Date
    /** The app the videos go to; by default each stays on its own. */
    appId?: string
    skip?: ReadonlySet<string>
  },
): Promise<{ asked: number; saved: number; removed: number }> {
  const { organizationId } = scope
  const ofChannel = and(eq(posts.organizationId, organizationId), eq(posts.platform, YOUTUBE), eq(posts.connectionId, input.connectionId))
  const due = new Date(input.now.getTime() - RECHECK_AFTER_DAYS * 86_400_000)
  const stored = await scope.run((db) =>
    db.select({ externalId: posts.externalId, appId: posts.appId }).from(posts).where(and(ofChannel, lt(posts.updatedAt, due))),
  )
  const asking = stored.filter((row) => !input.skip?.has(row.externalId))
  let saved = 0
  let removed = 0
  for (let i = 0; i < asking.length; i += VIDEO_BATCH) {
    const batch = asking.slice(i, i + VIDEO_BATCH)
    const videos = await input.client.videosById(input.token, batch.map((row) => row.externalId))
    const appOf = new Map(batch.map((row) => [row.externalId, row.appId]))
    const readings = videos.flatMap((video) => {
      const appId = input.appId ?? appOf.get(video.id)
      return appId ? [postReading(video, appId, input.connectionId)] : []
    })
    saved += await savePosts(scope, readings, input.today)
    const returned = new Set(videos.map((video) => video.id))
    const gone = batch.map((row) => row.externalId).filter((id) => !returned.has(id))
    if (gone.length > 0) {
      await scope.run((db) => db.delete(posts).where(and(ofChannel, inArray(posts.externalId, gone))))
      removed += gone.length
    }
  }
  return { asked: asking.length, saved, removed }
}

/**
 * The YouTube channels connected to an app: daily views, likes, comments and shares from
 * YouTube Analytics (posted two or three days late), subscribers as followers, and the videos
 * of the last year with their lifetime views, likes and comments. Older videos already stored are
 * read again by id once a week, and removed once YouTube no longer has them.
 */
export function createYouTubeConnector(
  options: { fetch?: typeof fetch; now?: () => Date; env?: NodeJS.ProcessEnv } = {},
): AppConnector {
  const now = options.now ?? (() => new Date())

  return {
    source: YOUTUBE,
    scope: 'app',

    async isConfigured(app, scope) {
      if (!youtubeConfig(options.env)) return false
      return (await channelConnections(scope, app.id)).length > 0
    },

    async sync(scope) {
      const { app, range, secrets } = scope
      const client = createYouTubeClient({ config: requireYouTubeConfig(options.env), fetch: options.fetch })
      const today = todayUtc(now())
      // One row per channel, metric and day; the dashboard sums the channels.
      const totals = new Map<string, number>()
      const add = (connectionId: string, metric: string, date: string, value: number) => {
        const key = `${connectionId}|${metric}|${date}`
        totals.set(key, (totals.get(key) ?? 0) + value)
      }
      const failures: string[] = []
      let followersComplete = true
      let rowsWritten = 0

      const channels = await channelConnections(scope, app.id)
      for (const connection of channels) {
        const name = connection.displayName ?? 'YouTube channel'
        if (connection.status === 'needs_reauth') {
          failures.push(`${name} has to be connected again`)
          followersComplete = false
          continue
        }
        try {
          const token = await accessToken(scope, secrets, client, connection, now())
          const channel = await client.myChannel(token)
          if (channel?.subscribers !== null && channel?.subscribers !== undefined) {
            add(connection.id, 'followers', today, channel.subscribers)
          } else followersComplete = false

          for (const day of await client.daily(token, range.from, range.to)) {
            add(connection.id, 'views', day.date, day.views)
            add(connection.id, 'likes', day.date, day.likes)
            add(connection.id, 'comments', day.date, day.comments)
            add(connection.id, 'shares', day.date, day.shares)
          }

          const uploads =
            channel?.uploadsPlaylistId ??
            ((connection.details as { uploadsPlaylistId?: string } | null)?.uploadsPlaylistId ?? null)
          const listed = new Set<string>()
          if (uploads) {
            const since = parseIsoDate(addDays(today, -POST_HISTORY_DAYS))
            const videos = await client.videosSince(token, uploads, since)
            for (const video of videos) listed.add(video.id)
            rowsWritten += await savePosts(scope, videos.map((video) => postReading(video, app.id, connection.id)), today)
          }
          // The rest of what is stored, once a week: older videos, and any the listing no longer returned.
          const upkeep = await refreshStoredVideos(scope, { client, token, connectionId: connection.id, today, now: now(), appId: app.id, skip: listed })
          rowsWritten += upkeep.saved

          await scope.run((db) =>
            db
              .update(connections)
              .set({ ...withStatus('ok', now()), lastSyncedAt: now(), updatedAt: now() })
              .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.id, connection.id))),
          )
        } catch (err) {
          followersComplete = false
          const lost = err instanceof YouTubeError && err.isAuthProblem
          await scope.run((db) =>
            db
              .update(connections)
              .set({ ...withStatus(lost ? 'needs_reauth' : 'error', now()), updatedAt: now() })
              .where(and(eq(connections.organizationId, scope.organizationId), eq(connections.id, connection.id))),
          )
          failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      let rows: NewMetric[] = [...totals].map(([key, value]) => {
        const [connectionId = '', metric = '', date = ''] = key.split('|')
        return { appId: app.id, connectionId, date, source: YOUTUBE, metric, value }
      })
      // A partial follower total would look like a drop, so no channel's count is written unless
      // every channel's is.
      if (!followersComplete) rows = rows.filter((row) => row.metric !== 'followers')
      rowsWritten += await upsertMetrics(scope, rows)
      if (failures.length > 0) {
        throw new Error(`${failures.length} of ${channels.length} YouTube channels failed. ${failures.join('; ')}`)
      }
      return { rowsWritten }
    },
  }
}
