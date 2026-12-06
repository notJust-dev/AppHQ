import { createServerFn } from '@tanstack/react-start'
import { TRPCClientError } from '@trpc/client'
import { z } from 'zod'
import { siteConfig } from '@/server/site'
import { requireDashboardAccess } from './auth'

/**
 * The API writes its 4xx messages for the person using the dashboard, so those are passed on.
 * Anything else (the API being down, a bug) gets a generic line instead of internals.
 */
function messageFrom(err: unknown, fallback: string): string {
  if (err instanceof TRPCClientError) {
    const code: unknown = err.data?.code
    if (code === 'BAD_REQUEST' || code === 'PRECONDITION_FAILED') return err.message
  }
  return fallback
}

export const listAppsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.apps.list.query())

export const getSyncStatusFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.sync.status.query())

export const getSyncScheduleFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.sync.schedule.query())

export const listSyncRunsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ sources: z.array(z.string().min(1).max(40)).min(1).max(10) }))
  .handler(({ data, context }) => context.api.sync.runs.query({ sources: data.sources }))

export const connectRevenueCatFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(
    z.object({
      apiKey: z.string().trim().min(8).max(500),
      appId: z.string().min(1).max(64).optional(),
      projectId: z.string().min(1).max(100).optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    try {
      const { projects } = await context.api.apps.connectRevenueCat.mutate(data)
      return { ok: true as const, projects }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not reach the API.') }
    }
  })

export const listAccountsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.accounts.list.query())

/** What the visitor may do with the connected accounts; only owners and admins may disconnect. */
export const accountPermissionsFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.accounts.permissions.query())

/** Revokes AppHQ's access to one account and deletes its data. Who may is the API's decision. */
export const disconnectAccountFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ connectionId: z.string().min(1).max(64) }))
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.accounts.disconnect.mutate(data)) }
    } catch (err) {
      // A refusal says who may disconnect, in the person's words.
      if (err instanceof TRPCClientError && err.data?.code === 'FORBIDDEN') return { ok: false as const, message: err.message }
      return { ok: false as const, message: messageFrom(err, 'Could not reach the API.') }
    }
  })

export const connectAppStoreFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(
    z.object({
      issuerId: z.string().trim().min(8).max(100),
      keyId: z.string().trim().min(4).max(40),
      vendorNumber: z.string().trim().regex(/^\d{4,15}$/),
      privateKey: z.string().trim().min(100).max(5000),
    }),
  )
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.accounts.connectAppStore.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not reach the API.') }
    }
  })

// The Admin key passes through to the API once, which uses it and keeps nothing.
export const startAppStoreReportsFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ keyId: z.string().trim().min(4).max(40), privateKey: z.string().trim().min(100).max(5000) }))
  .handler(async ({ data, context }) => {
    try {
      return { ok: true as const, ...(await context.api.accounts.startAppStoreReports.mutate(data)) }
    } catch (err) {
      return { ok: false as const, message: messageFrom(err, 'Could not reach the API.') }
    }
  })

// Self-hosted only: on the hosted AppHQ made-up apps would sit beside real ones.
export const loadDemoDataFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => {
    if (siteConfig().hosted) throw new Error('Demo data is not available here.')
    return context.api.demo.seed.mutate({})
  })

export const removeDemoDataFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.demo.clear.mutate())
