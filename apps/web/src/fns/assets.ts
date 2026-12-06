import { createServerFn } from '@tanstack/react-start'
import { TRPCClientError } from '@trpc/client'
import { z } from 'zod'
import { requireDashboardAccess } from './auth'

/** The API's own message for a problem with what was chosen; a generic line otherwise. */
function messageFrom(err: unknown, fallback: string): string {
  if (err instanceof TRPCClientError && err.data?.code === 'BAD_REQUEST') return err.message
  return fallback
}

export const listAssetsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.assets.list.query())

/** Gives an asset to an app, to a new app ('new'), to the portfolio ('portfolio'), or to none. */
export const assignAssetFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ assetId: z.uuid(), appId: z.string().min(1).max(64).nullable() }))
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.assets.assign.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not save that. Try again.') }
    }
  })

/** Several apps at once: the ones to add or link, and the ones looked at and left out. */
export const decideAssetsFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(
    z.object({
      assign: z.array(z.object({ assetId: z.uuid(), appId: z.union([z.uuid(), z.literal('new')]) })).max(500),
      ignore: z.array(z.uuid()).max(500),
    }),
  )
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.assets.decide.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not save that. Try again.') }
    }
  })

/** Marks found apps and projects as seen, so they no longer count as new. */
export const markSeenFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ assetIds: z.array(z.uuid()).min(1).max(500) }))
  .handler(({ data, context }) => context.api.assets.seen.mutate(data))

/** Stops tracking an app: removes it with its numbers; what fed it can be added again. */
export const removeAppFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: z.string().min(1).max(64) }))
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.apps.remove.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not remove the app. Try again.') }
    }
  })

export const createAppFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ name: z.string().trim().min(1).max(80) }))
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.apps.create.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not add the app. Try again.') }
    }
  })

/** Renames an app; its address stays the same. */
export const renameAppFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ appId: z.string().min(1).max(64), name: z.string().trim().min(1).max(80) }))
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.apps.rename.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not rename the app. Try again.') }
    }
  })
