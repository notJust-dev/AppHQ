import { and, eq } from 'drizzle-orm'
import { AppStoreError, createAppStoreClient } from '../connectors/app-store/client.js'
import { findAppStoreConnection, readAppStoreCredentials } from '../connectors/app-store/connector.js'
import { GoogleAuthError } from '../connectors/google-play/auth.js'
import { findPlayConnection, readPlayCredentials } from '../connectors/google-play/connector.js'
import { PLAY_REPLY_LIMIT, PlayReplyError, replyToPlayReview } from '../connectors/google-play/reply.js'
import { assets, reviews } from '../db/schema.js'
import type { Secrets } from '../lib/crypto.js'
import type { Scope } from '../organizations/scope.js'

/**
 * The longest reply each store takes. Google documents 350 characters. Apple documents no limit
 * for the API; App Store Connect's own reply box stops at 5,970, so the same holds here.
 */
export const REPLY_LIMITS = { app_store: 5970, google_play: PLAY_REPLY_LIMIT } as const

/** A reply the store refused, or one that can't be sent from here, in words for the person. */
export class ReplyError extends Error {}

/** The Play review id in a review's console link; reviews read without one can't be answered here. */
export const playReviewId = (url: string | null) => {
  const match = url ? /reviewId=([^&#]+)/.exec(url) : null
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

export interface SentReply {
  reply: string
  repliedAt: string
  /** Apple publishes a response after a check of its own, within a day. */
  pending: boolean
}

/**
 * Sends a reply to one review through its store, with the organization's stored key, and keeps
 * it on the review, which is then read. The store's copy replaces it at the next sync.
 */
export async function sendReply(
  scope: Scope,
  secrets: Secrets,
  input: { reviewId: string; text: string },
  options: { fetch?: typeof fetch } = {},
): Promise<SentReply> {
  const text = input.text.trim()
  if (!text) throw new ReplyError('Write a reply first.')

  const [review] = await scope.run((db) =>
    db
      .select({ id: reviews.id, appId: reviews.appId, store: reviews.store, externalId: reviews.externalId, url: reviews.url })
      .from(reviews)
      .where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.id, input.reviewId)))
      .limit(1),
  )
  if (!review) throw new ReplyError('That review is no longer here.')
  if (review.store !== 'app_store' && review.store !== 'google_play') throw new ReplyError('Replies go to the App Store or Google Play only.')
  const limit = REPLY_LIMITS[review.store]
  if (text.length > limit) throw new ReplyError(`Keep it to ${limit.toLocaleString('en-US')} characters; this is ${text.length.toLocaleString('en-US')}.`)

  let pending = false
  let at: Date
  if (review.store === 'app_store') {
    const connection = await findAppStoreConnection(scope)
    if (!connection?.accessTokenEnc) throw new ReplyError('Connect App Store Connect in Integrations to reply from here.')
    const client = createAppStoreClient({ credentials: readAppStoreCredentials(secrets, connection.accessTokenEnc), fetch: options.fetch })
    try {
      const sent = await client.respondToReview(review.externalId, text)
      pending = sent.state !== 'PUBLISHED'
      at = sent.at
    } catch (err) {
      if (err instanceof AppStoreError && err.isAuthProblem) {
        throw new ReplyError(
          'App Store Connect refused the reply. The connected key needs the Admin or Customer Support role to answer reviews; connect one that has it, or reply in App Store Connect.',
        )
      }
      if (err instanceof AppStoreError) throw new ReplyError(`App Store Connect refused the reply: ${err.message}`)
      throw err
    }
  } else {
    const reviewId = playReviewId(review.url)
    if (!reviewId) throw new ReplyError('Google Play gave no id for this review, so it can only be answered in the Play Console.')
    const [android] = await scope.run((db) =>
      db
        .select({ packageName: assets.externalId })
        .from(assets)
        .where(and(eq(assets.organizationId, scope.organizationId), eq(assets.appId, review.appId), eq(assets.kind, 'android_app')))
        .limit(1),
    )
    if (!android) throw new ReplyError('This app has no Google Play package any more. Link it on the Apps page.')
    const connection = await findPlayConnection(scope)
    if (!connection?.accessTokenEnc) throw new ReplyError('Connect Google Play in Integrations to reply from here.')
    const credentials = readPlayCredentials(secrets, connection.accessTokenEnc)
    try {
      at = (await replyToPlayReview({ serviceAccount: credentials.serviceAccount, packageName: android.packageName, reviewId, text, fetch: options.fetch })).at
    } catch (err) {
      if (err instanceof PlayReplyError && (err.status === 401 || err.status === 403)) {
        throw new ReplyError(
          'Google Play refused the reply. Turn on the Google Play Android Developer API in the service account’s Cloud project, and give the account "Reply to reviews" in the Play Console (Users and permissions).',
        )
      }
      if (err instanceof PlayReplyError) throw new ReplyError(`Google Play refused the reply: ${err.message}`)
      if (err instanceof GoogleAuthError) throw new ReplyError(`Google refused the service account: ${err.message}`)
      throw err
    }
  }

  await scope.run((db) =>
    db
      .update(reviews)
      .set({ reply: text, repliedAt: at, doneAt: new Date() })
      .where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.id, review.id))),
  )
  return { reply: text, repliedAt: at.toISOString(), pending }
}
