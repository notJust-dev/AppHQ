import { z } from 'zod'
import { createTokenSource, type ServiceAccount } from './auth.js'

/**
 * Replying to a Google Play review through the Play Developer API. Reading reviews needs only the
 * bucket (see reviews.ts); replying needs this API, the androidpublisher scope, and the service
 * account invited to the Play Console with the "Reply to reviews" permission. Google keeps
 * replies to 350 characters.
 */

export const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
export const PLAY_REPLY_LIMIT = 350

const BASE_URL = process.env.GOOGLE_PLAY_PUBLISHER_URL ?? 'https://androidpublisher.googleapis.com'

export class PlayReplyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'PlayReplyError'
  }
}

const replyResponse = z.object({
  result: z.object({ replyText: z.string().optional(), lastEdited: z.object({ seconds: z.string().optional() }).optional() }).optional(),
})
const errorResponse = z.object({ error: z.object({ message: z.string().optional() }).optional() })

/** Posts, or replaces, the developer's public reply to one review. */
export async function replyToPlayReview(options: {
  serviceAccount: ServiceAccount
  packageName: string
  reviewId: string
  text: string
  fetch?: typeof fetch
  baseUrl?: string
}): Promise<{ at: Date }> {
  const doFetch = options.fetch ?? fetch
  const token = createTokenSource(options.serviceAccount, ANDROID_PUBLISHER_SCOPE, { fetch: options.fetch })
  const url = `${(options.baseUrl ?? BASE_URL).replace(/\/$/, '')}/androidpublisher/v3/applications/${encodeURIComponent(
    options.packageName,
  )}/reviews/${encodeURIComponent(options.reviewId)}:reply`
  const response = await doFetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ replyText: options.text }),
    signal: AbortSignal.timeout(30_000),
  })
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = errorResponse.safeParse(body).data?.error?.message
    throw new PlayReplyError(response.status, message ?? `Google Play answered ${response.status}`)
  }
  const seconds = replyResponse.safeParse(body).data?.result?.lastEdited?.seconds
  return { at: seconds ? new Date(Number(seconds) * 1000) : new Date() }
}
