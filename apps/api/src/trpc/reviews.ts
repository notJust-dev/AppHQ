import { TRPCError } from '@trpc/server'
import { and, asc, count, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.js'
import { apps, replyTemplates, reviews } from '../db/schema.js'
import { MissingEncryptionKeyError } from '../lib/crypto.js'
import { languageOf } from '../organizations/language.js'
import { scopeFor, type Scope } from '../organizations/scope.js'
import { getRatingsOverview, getReviewAlerts, getReviewTrends } from '../queries/review-insights.js'
import { getReviewSummary, listReviews, reviewConditions, reviewFilters } from '../queries/reviews.js'
import { ReviewAiError, draftReply, reviewAiConfig } from '../reviews/ai.js'
import { REPLY_LIMITS, ReplyError, sendReply } from '../reviews/reply.js'
import { markReviews } from '../reviews/save.js'
import { getReviewSettings, saveReviewSettings, translateWaiting } from '../reviews/translate.js'
import { procedure, router, type ApiContext, type DashboardVia } from './init.js'

/** The longest set of instructions, organization-wide or per app. */
const MAX_INSTRUCTIONS = 4000
/** The most saved replies an organization keeps. */
const MAX_TEMPLATES = 50

const instructions = z.string().trim().max(MAX_INSTRUCTIONS).nullable()

/** The AI settings, or a clear refusal when the API has no key. */
function aiOrRefuse() {
  const config = reviewAiConfig()
  if (!config) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'AI is off: set ANTHROPIC_API_KEY on the API to translate reviews and draft replies.' })
  }
  return config
}

/** The language of the person behind the request; see organizations/language.ts. */
async function languageOfRequest(ctx: Scope & Pick<ApiContext, 'account'> & { via: DashboardVia; background: { db: Db } }) {
  return languageOf(ctx.background.db, ctx.organizationId, ctx.via === 'account' ? await ctx.account() : null)
}

function aiError(err: unknown): never {
  if (err instanceof ReviewAiError) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message })
  throw err
}

/** The reviews inbox: written App Store and Google Play reviews, to do or done. */
export const reviewsRouter = router({
  /**
   * A page of the inbox, with translations into the person's language. Opening the inbox starts
   * translating what still waits; `translating` says to look again shortly.
   */
  list: procedure.input(listReviews.input.omit({ language: true })).query(async ({ ctx, input }) => {
    const language = await languageOfRequest(ctx)
    const page = await listReviews.handler(ctx, { ...input, language })
    const translating = input.before ? false : await translateWaiting(scopeFor(ctx.background.db, ctx.organizationId), language, ctx.log)
    return { ...page, translating }
  }),

  summary: procedure.input(getReviewSummary.input).query(({ ctx, input }) => getReviewSummary.handler(ctx, input)),

  trends: procedure.input(getReviewTrends.input).query(({ ctx, input }) => getReviewTrends.handler(ctx, input)),

  ratings: procedure.input(getRatingsOverview.input).query(({ ctx, input }) => getRatingsOverview.handler(ctx, input)),

  alerts: procedure.input(getReviewAlerts.input).query(({ ctx, input }) => getReviewAlerts.handler(ctx, input)),

  /** How many reviews are to do, across every app, for the sidebar. */
  todoCount: procedure.query(async ({ ctx }) => {
    const [row] = await ctx.run((db) =>
      db
        .select({ count: count() })
        .from(reviews)
        .where(and(eq(reviews.organizationId, ctx.organizationId), isNull(reviews.doneAt))),
    )
    return { count: row?.count ?? 0 }
  }),

  /** Marks the given reviews, or every review matching the filters, done or to do again. */
  mark: procedure
    .input(
      z.object({
        ids: z.array(z.uuid()).min(1).max(500).optional(),
        filters: z.object(reviewFilters).optional(),
        done: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!input.ids && !input.filters) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Say which reviews: ids or filters.' })
      }
      const changed = await markReviews(
        ctx,
        input.filters ? reviewConditions(ctx.organizationId, input.filters) : undefined,
        input.done,
        input.ids,
      )
      return { changed }
    }),

  /** Posts a reply to the review's store with the connected key; a new reply replaces the old. */
  reply: procedure
    .input(z.object({ reviewId: z.uuid(), text: z.string().max(REPLY_LIMITS.app_store) }))
    .mutation(async ({ ctx, input }) => {
      try {
        const sent = await sendReply(ctx, ctx.background.secrets, input)
        ctx.log.info('reviews: a reply was sent')
        return sent
      } catch (err) {
        if (err instanceof ReplyError) throw new TRPCError({ code: 'BAD_REQUEST', message: err.message })
        if (err instanceof MissingEncryptionKeyError) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: err.message })
        throw err
      }
    }),

  /** Whether AI features are on, and with which model. */
  aiStatus: procedure.query(() => {
    const config = reviewAiConfig()
    return { enabled: config !== null, model: config?.model ?? null }
  }),

  /** A reply to one review written by Claude, following the organization's and the app's instructions. */
  draftReply: procedure
    .input(z.object({ reviewId: z.uuid(), templateId: z.uuid().optional() }))
    .mutation(async ({ ctx, input }) => {
      const config = aiOrRefuse()
      const [review] = await ctx.run((db) =>
        db
          .select({
            id: reviews.id,
            store: reviews.store,
            rating: reviews.rating,
            title: reviews.title,
            body: reviews.body,
            appName: apps.name,
            appInstructions: apps.replyInstructions,
          })
          .from(reviews)
          .innerJoin(apps, and(eq(apps.organizationId, reviews.organizationId), eq(apps.id, reviews.appId)))
          .where(and(eq(reviews.organizationId, ctx.organizationId), eq(reviews.id, input.reviewId)))
          .limit(1),
      )
      if (!review) throw new TRPCError({ code: 'NOT_FOUND', message: 'That review is no longer here.' })
      if (review.store !== 'app_store' && review.store !== 'google_play') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Replies go to the App Store or Google Play only.' })
      }
      const store = review.store
      let template: string | null = null
      if (input.templateId) {
        const [row] = await ctx.run((db) =>
          db
            .select({ body: replyTemplates.body })
            .from(replyTemplates)
            .where(and(eq(replyTemplates.organizationId, ctx.organizationId), eq(replyTemplates.id, input.templateId!)))
            .limit(1),
        )
        template = row?.body ?? null
      }
      const settings = await getReviewSettings(ctx)
      return draftReply(config, {
        review: { id: review.id, rating: review.rating, title: review.title, body: review.body, store },
        appName: review.appName,
        language: await languageOfRequest(ctx),
        maxLength: REPLY_LIMITS[store],
        instructions: { organization: settings.replyInstructions, app: review.appInstructions },
        template,
      }).catch(aiError)
    }),

  /** The organization's review settings: what every drafted reply should follow. */
  settings: router({
    get: procedure.query(async ({ ctx }) => {
      const { replyInstructions } = await getReviewSettings(ctx)
      return { replyInstructions }
    }),

    save: procedure.input(z.object({ replyInstructions: instructions })).mutation(async ({ ctx, input }) => {
      await saveReviewSettings(ctx, { replyInstructions: input.replyInstructions || null })
      return { ok: true as const }
    }),
  }),

  /** What every drafted reply to one app's reviews should know, on top of the organization's. */
  appInstructions: router({
    list: procedure.query(({ ctx }) =>
      ctx.run((db) =>
        db
          .select({ appId: apps.id, name: apps.name, replyInstructions: apps.replyInstructions })
          .from(apps)
          .where(and(eq(apps.organizationId, ctx.organizationId), eq(apps.kind, 'app')))
          .orderBy(asc(apps.name)),
      ),
    ),

    save: procedure.input(z.object({ appId: z.uuid(), replyInstructions: instructions })).mutation(async ({ ctx, input }) => {
      const updated = await ctx.run((db) =>
        db
          .update(apps)
          .set({ replyInstructions: input.replyInstructions || null })
          .where(and(eq(apps.organizationId, ctx.organizationId), eq(apps.id, input.appId)))
          .returning({ id: apps.id }),
      )
      if (updated.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'That app is no longer here.' })
      return { ok: true as const }
    }),
  }),

  /** Saved replies, to post as they are or to start a drafted reply from. */
  templates: router({
    list: procedure.query(({ ctx }) =>
      ctx.run((db) =>
        db
          .select({ id: replyTemplates.id, name: replyTemplates.name, body: replyTemplates.body, updatedAt: replyTemplates.updatedAt })
          .from(replyTemplates)
          .where(eq(replyTemplates.organizationId, ctx.organizationId))
          .orderBy(asc(replyTemplates.name)),
      ),
    ),

    create: procedure
      .input(z.object({ name: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(REPLY_LIMITS.app_store) }))
      .mutation(async ({ ctx, input }) => {
        return ctx.run(async (db) => {
          const [existing] = await db.select({ count: count() }).from(replyTemplates).where(eq(replyTemplates.organizationId, ctx.organizationId))
          if ((existing?.count ?? 0) >= MAX_TEMPLATES) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: `Keep up to ${MAX_TEMPLATES} saved replies; delete one first.` })
          }
          const [row] = await db
            .insert(replyTemplates)
            .values({ organizationId: ctx.organizationId, name: input.name, body: input.body })
            .returning({ id: replyTemplates.id })
          return { id: row!.id }
        })
      }),

    update: procedure
      .input(z.object({ id: z.uuid(), name: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(REPLY_LIMITS.app_store) }))
      .mutation(async ({ ctx, input }) => {
        const updated = await ctx.run((db) =>
          db
            .update(replyTemplates)
            .set({ name: input.name, body: input.body, updatedAt: new Date() })
            .where(and(eq(replyTemplates.organizationId, ctx.organizationId), eq(replyTemplates.id, input.id)))
            .returning({ id: replyTemplates.id }),
        )
        if (updated.length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'That saved reply is no longer here.' })
        return { ok: true as const }
      }),

    delete: procedure.input(z.object({ id: z.uuid() })).mutation(async ({ ctx, input }) => {
      await ctx.run((db) =>
        db.delete(replyTemplates).where(and(eq(replyTemplates.organizationId, ctx.organizationId), eq(replyTemplates.id, input.id))),
      )
      return { ok: true as const }
    }),
  }),
})
