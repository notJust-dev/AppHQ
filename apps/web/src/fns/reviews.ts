import { createServerFn } from '@tanstack/react-start'
import { TRPCClientError } from '@trpc/client'
import { z } from 'zod'
import { requireDashboardAccess } from './auth'

const filters = {
  appId: z.string().min(1).max(64).optional(),
  store: z.enum(['app_store', 'google_play']).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  status: z.enum(['todo', 'done']).optional(),
  search: z.string().trim().min(1).max(100).optional(),
}

/** One page of reviews, newest first. */
export const listReviewsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ ...filters, before: z.object({ createdAt: z.string(), id: z.string() }).optional() }))
  .handler(({ data, context }) => context.api.reviews.list.query({ ...data, limit: 30 }))

export const reviewSummaryFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: filters.appId, store: filters.store }))
  .handler(({ data, context }) => context.api.reviews.summary.query(data))

/** Each app's store ratings and how they moved, its recent written reviews, and what waits. */
export const ratingsOverviewFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: filters.appId }))
  .handler(({ data, context }) => context.api.reviews.ratings.query(data))

export const todoReviewsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.reviews.todoCount.query())

/** Marks reviews done or to do again: by id, or every one matching the filters. */
export const markReviewsFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(
    z.object({
      ids: z.array(z.string()).min(1).max(500).optional(),
      filters: z.object(filters).optional(),
      done: z.boolean(),
    }),
  )
  .handler(({ data, context }) => context.api.reviews.mark.mutate(data))

/**
 * Runs a change, giving the API's own words when it refuses (a store that said no, AI that is
 * off) and a generic line otherwise.
 */
async function attempt<T>(run: () => Promise<T>, fallback: string): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    return { ok: true, value: await run() }
  } catch (err) {
    const code: unknown = err instanceof TRPCClientError ? err.data?.code : undefined
    if (err instanceof TRPCClientError && (code === 'BAD_REQUEST' || code === 'PRECONDITION_FAILED' || code === 'NOT_FOUND')) {
      return { ok: false, message: err.message }
    }
    return { ok: false, message: fallback }
  }
}

const dates = { from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }

/** Reviews per day and store, where they come from, and the stores' own rating over the range. */
export const reviewTrendsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: filters.appId, store: filters.store, ...dates }))
  .handler(({ data, context }) => context.api.reviews.trends.query(data))

/** Apps whose last week of reviews looks like an attack. */
export const reviewAlertsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: filters.appId }))
  .handler(({ data, context }) => context.api.reviews.alerts.query(data))

/** Posts a reply to the review's store. */
export const replyToReviewFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ reviewId: z.string(), text: z.string().max(6000) }))
  .handler(({ data, context }) => attempt(() => context.api.reviews.reply.mutate(data), 'Could not send the reply. Try again.'))

/** Whether AI features are on. */
export const reviewAiStatusFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.reviews.aiStatus.query())

/** A reply drafted by Claude, optionally from a saved reply. */
export const draftReplyFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ reviewId: z.string(), templateId: z.string().optional() }))
  .handler(({ data, context }) => attempt(() => context.api.reviews.draftReply.mutate(data), 'Could not draft a reply. Try again.'))

export const reviewSettingsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.reviews.settings.get.query())

export const saveReviewSettingsFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ replyInstructions: z.string().max(4000).nullable() }))
  .handler(({ data, context }) => attempt(() => context.api.reviews.settings.save.mutate(data), 'Could not save that. Try again.'))

export const appReplyInstructionsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.reviews.appInstructions.list.query())

export const saveAppReplyInstructionsFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: z.string(), replyInstructions: z.string().max(4000).nullable() }))
  .handler(({ data, context }) => attempt(() => context.api.reviews.appInstructions.save.mutate(data), 'Could not save that. Try again.'))

export const replyTemplatesFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.reviews.templates.list.query())

const template = { name: z.string().max(80), body: z.string().max(6000) }

export const createReplyTemplateFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object(template))
  .handler(({ data, context }) => attempt(() => context.api.reviews.templates.create.mutate(data), 'Could not save that. Try again.'))

export const updateReplyTemplateFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ id: z.string(), ...template }))
  .handler(({ data, context }) => attempt(() => context.api.reviews.templates.update.mutate(data), 'Could not save that. Try again.'))

export const deleteReplyTemplateFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ id: z.string() }))
  .handler(({ data, context }) => attempt(() => context.api.reviews.templates.delete.mutate(data), 'Could not delete that. Try again.'))
