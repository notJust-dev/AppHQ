import { and, count, desc, eq, gte, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { apps, assets, reviews, type ReviewTranslation } from '../db/schema.js'
import { toAlpha2 } from '../lib/countries.js'
import { REPLY_LIMITS } from '../reviews/reply.js'
import { DEFAULT_LANGUAGE } from '../organizations/language.js'
import { defineQuery } from './define.js'

export const REVIEW_STORES = ['app_store', 'google_play'] as const

export const REVIEW_STATUSES = ['todo', 'done'] as const

/** The filters every review query and the bulk "mark done" share. */
export const reviewFilters = {
  appId: z.uuid().optional().describe('Only this app (an id from list_apps).'),
  store: z.enum(REVIEW_STORES).optional().describe('Only this store.'),
  rating: z.number().int().min(1).max(5).optional().describe('Only reviews with this many stars.'),
  status: z
    .enum(REVIEW_STATUSES)
    .optional()
    .describe('Only reviews still to do in the dashboard, or only done ones (replied to or marked done). Default: both.'),
  search: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Only reviews whose title or text contains this, ignoring case, in the original or a translation.'),
}

export type ReviewFilters = {
  appId?: string
  store?: (typeof REVIEW_STORES)[number]
  rating?: number
  status?: (typeof REVIEW_STATUSES)[number]
  search?: string
}

/** A LIKE pattern matching `text` anywhere, its own % and _ taken literally. */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`

/** The title or text, as written or in any translation, contains `text`. */
function matching(text: string): SQL {
  const pattern = containing(text)
  return sql`(${reviews.title} ilike ${pattern} or ${reviews.body} ilike ${pattern} or exists (
    select 1 from jsonb_each(${reviews.translations}) as t(language, entry)
    where t.entry ->> 'title' ilike ${pattern} or t.entry ->> 'body' ilike ${pattern}
  ))`
}

/** One organization's reviews matching the filters. */
export function reviewConditions(organizationId: string, filters: ReviewFilters): SQL | undefined {
  return and(
    eq(reviews.organizationId, organizationId),
    filters.appId ? eq(reviews.appId, filters.appId) : undefined,
    filters.store ? eq(reviews.store, filters.store) : undefined,
    filters.rating ? eq(reviews.rating, filters.rating) : undefined,
    filters.status === 'todo' ? isNull(reviews.doneAt) : filters.status === 'done' ? isNotNull(reviews.doneAt) : undefined,
    filters.search ? matching(filters.search) : undefined,
  )
}

/**
 * Where to answer a review by hand: App Store Connect's ratings page for the app (Apple gives no
 * link to one review), or the Play Console link Google gives with the review.
 */
export function storeLink(store: string, appleId: string | null, url: string | null): string | null {
  if (store === 'app_store') {
    return appleId ? `https://appstoreconnect.apple.com/apps/${encodeURIComponent(appleId)}/distribution/activity/ios/ratingsResponses` : null
  }
  return url
}

export const listReviews = defineQuery({
  name: 'list_reviews',
  description:
    'Written App Store and Google Play reviews, newest first, with the app, store, star rating, ' +
    'title and text, the reviewer (App Store nickname) and country, or language and device ' +
    '(Google Play), the app version, the developer reply if any, whether it is done in the ' +
    'dashboard (replied to or marked done), its translation into `language` when it is written in ' +
    'another, and a link to answer it in the store\'s console. Page with `before`, the `next` cursor of the ' +
    'previous page.',
  input: z.object({
    ...reviewFilters,
    before: z.object({ createdAt: z.iso.datetime(), id: z.uuid() }).optional().describe('The `next` cursor of the previous page.'),
    limit: z.number().int().min(1).max(100).default(30),
    language: z.string().trim().min(2).max(20).optional().describe(`The language to give translations in. Default: ${DEFAULT_LANGUAGE}.`),
  }),
  async handler(scope, input) {
    const language = input.language ?? DEFAULT_LANGUAGE
    return scope.run(async (db) => {
      const { organizationId } = scope
      const cursor = input.before
        ? or(
            lt(reviews.createdAt, new Date(input.before.createdAt)),
            and(eq(reviews.createdAt, new Date(input.before.createdAt)), lt(reviews.id, input.before.id)),
          )
        : undefined
      const rows = await db
        .select({
          id: reviews.id,
          appId: reviews.appId,
          appName: apps.name,
          store: reviews.store,
          rating: reviews.rating,
          title: reviews.title,
          body: reviews.body,
          author: reviews.author,
          territory: reviews.territory,
          language: reviews.language,
          appVersion: reviews.appVersion,
          device: reviews.device,
          url: reviews.url,
          reply: reviews.reply,
          repliedAt: reviews.repliedAt,
          createdAt: reviews.createdAt,
          editedAt: reviews.editedAt,
          doneAt: reviews.doneAt,
          sourceLanguage: reviews.sourceLanguage,
          translation: sql<ReviewTranslation | null>`${reviews.translations} -> ${language}::text`,
          appleId: sql<string | null>`(
            select ${assets.externalId} from ${assets}
            where ${assets.organizationId} = ${reviews.organizationId} and ${assets.appId} = ${reviews.appId}
              and ${assets.kind} = 'ios_app' and not ${assets.ignored}
            order by ${assets.createdAt} limit 1
          )`,
        })
        .from(reviews)
        .innerJoin(apps, and(eq(apps.organizationId, reviews.organizationId), eq(apps.id, reviews.appId)))
        .where(and(reviewConditions(organizationId, input), cursor))
        .orderBy(desc(reviews.createdAt), desc(reviews.id))
        .limit(input.limit + 1)

      const page = rows.slice(0, input.limit)
      const last = page.at(-1)
      return {
        reviews: page.map(({ appleId, territory, translation, ...row }) => ({
          ...row,
          territory,
          /** The review in `language`, when it is written in another and was translated. */
          translatedTitle: translation?.title ?? null,
          translatedBody: translation?.body ?? null,
          translatedTo: translation ? language : null,
          /** ISO 3166-1 alpha-2, e.g. US: the App Store's territory. Google Play gives a language instead. */
          country: territory ? toAlpha2(territory) : null,
          storeUrl: storeLink(row.store, appleId, row.url),
          replyLimit: row.store === 'app_store' || row.store === 'google_play' ? REPLY_LIMITS[row.store] : null,
          createdAt: row.createdAt.toISOString(),
          editedAt: row.editedAt?.toISOString() ?? null,
          repliedAt: row.repliedAt?.toISOString() ?? null,
          done: row.doneAt !== null,
          doneAt: undefined,
        })),
        next: rows.length > input.limit && last ? { createdAt: last.createdAt.toISOString(), id: last.id } : null,
      }
    })
  },
})

/** Days in each window of the recent comparison. */
const RECENT_DAYS = 30
/** The stars at or under which a review counts as a low rating: the ones to answer first. */
export const LOW_RATING = 2

export const getReviewSummary = defineQuery({
  name: 'get_review_summary',
  description:
    'Where the written reviews stand, for one app or store or all: how many, the average star ' +
    `rating, how many have each rating (and how many of those are to do), how many are still to do (and how many of those gave ` +
    `${LOW_RATING} stars or fewer, and the oldest), and the last ${RECENT_DAYS} days ` +
    `against the ${RECENT_DAYS} before (count and average).`,
  input: z.object({ appId: reviewFilters.appId, store: reviewFilters.store }),
  async handler(scope, input) {
    return scope.run(async (db) => {
      const { organizationId } = scope
      const where = reviewConditions(organizationId, input)
      const now = Date.now()
      const recentFrom = new Date(now - RECENT_DAYS * 86_400_000)
      const previousFrom = new Date(now - 2 * RECENT_DAYS * 86_400_000)

      const [byRating, [todo], [recent], [previous]] = await Promise.all([
        db
          .select({
            rating: reviews.rating,
            count: count(),
            todo: sql<number>`count(*) filter (where ${reviews.doneAt} is null)::int`,
          })
          .from(reviews)
          .where(where)
          .groupBy(reviews.rating),
        db
          .select({
            count: count(),
            low: sql<number>`count(*) filter (where ${reviews.rating} <= ${LOW_RATING})::int`,
            oldest: sql<Date | null>`min(${reviews.createdAt})`,
          })
          .from(reviews)
          .where(and(where, isNull(reviews.doneAt))),
        db
          .select({ count: count(), average: sql<string | null>`avg(${reviews.rating})` })
          .from(reviews)
          .where(and(where, gte(reviews.createdAt, recentFrom))),
        db
          .select({ count: count(), average: sql<string | null>`avg(${reviews.rating})` })
          .from(reviews)
          .where(and(where, gte(reviews.createdAt, previousFrom), lt(reviews.createdAt, recentFrom))),
      ])

      // Each rating's reviews, and how many of them are to do: a list of one status, filtered to a
      // rating, holds the one or the other.
      const distribution = [5, 4, 3, 2, 1].map((stars) => {
        const row = byRating.find((entry) => entry.rating === stars)
        return { rating: stars, count: row?.count ?? 0, todo: row?.todo ?? 0 }
      })
      const total = distribution.reduce((sum, row) => sum + row.count, 0)
      const average = total === 0 ? null : distribution.reduce((sum, row) => sum + row.rating * row.count, 0) / total
      const round = (value: string | null | undefined) => (value == null ? null : Math.round(Number(value) * 100) / 100)

      return {
        total,
        average: average === null ? null : Math.round(average * 100) / 100,
        distribution,
        todo: todo?.count ?? 0,
        /** Of those to do, how many gave 1 or 2 stars. */
        todoLow: todo?.low ?? 0,
        /** When the longest-waiting review to do was written. */
        oldestTodo: todo?.oldest ? new Date(todo.oldest).toISOString() : null,
        recentDays: RECENT_DAYS,
        recent: { count: recent?.count ?? 0, average: round(recent?.average) },
        previous: { count: previous?.count ?? 0, average: round(previous?.average) },
      }
    })
  },
})
