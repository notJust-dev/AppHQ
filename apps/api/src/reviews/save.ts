import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm'
import type { Scope } from '../organizations/scope.js'
import { reviews, type NewReview } from '../db/schema.js'

const CHUNK = 500

/** A review older than this when first imported arrives read; newer ones wait in the inbox. */
export const TODO_DAYS = 14

/** A review as a connector read it from a store. */
export type ReviewReading = Omit<
  NewReview,
  | 'id'
  | 'organizationId'
  | 'doneAt'
  | 'fetchedAt'
  | 'sourceLanguage'
  | 'translations'
>

/**
 * How long a reply sent from the dashboard is kept when the store doesn't return it yet. Apple
 * checks a response before publishing it, within a day, and may leave it out until then.
 */
const SENT_REPLY_GRACE = sql`interval '2 days'`

/**
 * Saves reviews, updating any already saved. A new review arrives to do when it is recent and
 * unanswered; an old one (a year of history read on connect) or one already answered arrives
 * done. A review whose rating, title or text changed is to do again, and loses its
 * translations; one answered since, in the store's console, is done.
 */
export async function saveReviews(
  scope: Scope,
  readings: ReviewReading[],
  now: Date = new Date(),
): Promise<number> {
  const { organizationId } = scope
  const cutoff = new Date(now.getTime() - TODO_DAYS * 86_400_000)
  if (readings.length === 0) return 0
  await scope.run(async (db) => {
    for (let i = 0; i < readings.length; i += CHUNK) {
      await db
        .insert(reviews)
        .values(
          readings.slice(i, i + CHUNK).map((reading) => ({
            ...reading,
            organizationId,
            // Answered already, in the store's console, or old: nothing left to do.
            doneAt: reading.createdAt < cutoff || reading.reply ? now : null,
            fetchedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [reviews.organizationId, reviews.store, reviews.externalId],
          set: {
            appId: sql`excluded.app_id`,
            rating: sql`excluded.rating`,
            title: sql`excluded.title`,
            body: sql`excluded.body`,
            author: sql`excluded.author`,
            territory: sql`excluded.territory`,
            language: sql`excluded.language`,
            appVersion: sql`excluded.app_version`,
            device: sql`excluded.device`,
            url: sql`excluded.url`,
            reply: sql`case when excluded.reply is null and ${reviews.repliedAt} > now() - ${SENT_REPLY_GRACE}
              then ${reviews.reply} else excluded.reply end`,
            repliedAt: sql`case when excluded.reply is null and ${reviews.repliedAt} > now() - ${SENT_REPLY_GRACE}
              then ${reviews.repliedAt} else excluded.replied_at end`,
            editedAt: sql`excluded.edited_at`,
            fetchedAt: sql`excluded.fetched_at`,
            sourceLanguage: sql`case when ${reviews.title} is distinct from excluded.title or ${reviews.body} is distinct from excluded.body
              then null else ${reviews.sourceLanguage} end`,
            translations: sql`case when ${reviews.title} is distinct from excluded.title or ${reviews.body} is distinct from excluded.body
              then '{}'::jsonb else ${reviews.translations} end`,
            // Edited by the reviewer: to do again. Answered since, in the store's console: done.
            doneAt: sql`case when ${reviews.rating} <> excluded.rating
              or ${reviews.title} is distinct from excluded.title
              or ${reviews.body} is distinct from excluded.body
              then null
              when excluded.reply is not null and ${reviews.reply} is distinct from excluded.reply
              then coalesce(${reviews.doneAt}, now())
              else ${reviews.doneAt} end`,
          },
        })
    }
  })
  return readings.length
}

/**
 * Marks reviews done or to do again: the ones given by id, or every review matching `where` (a
 * bulk "mark all as done" over the inbox's filters). Returns how many changed.
 */
export async function markReviews(
  scope: Scope,
  where: SQL | undefined,
  done: boolean,
  ids?: string[],
): Promise<number> {
  const { organizationId } = scope
  const changed = await scope.run((db) => db
    .update(reviews)
    .set({ doneAt: done ? new Date() : null })
    .where(
      and(
        eq(reviews.organizationId, organizationId),
        ids ? inArray(reviews.id, ids) : where,
        // Only the ones whose state changes, so the count means something.
        done ? isNull(reviews.doneAt) : isNotNull(reviews.doneAt),
      ),
    )
    .returning({ id: reviews.id }))
  return changed.length
}
