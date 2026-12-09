import { createServerFn } from '@tanstack/react-start'
import { TRPCClientError } from '@trpc/client'
import { z } from 'zod'
import { requireDashboardAccess } from './auth'

/**
 * The visitor's preferences that the API keeps: for now their language. With an account they are
 * its own; with the dashboard password, the organization's. The theme stays in the browser.
 */
export const preferencesFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .handler(({ context }) => context.api.preferences.get.query())

export const savePreferencesFn = createServerFn({ method: 'POST' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ language: z.enum(['en']) }))
  .handler(async ({ data, context }) => {
    try {
      await context.api.preferences.save.mutate(data)
      return { ok: true as const }
    } catch (err) {
      const code: unknown = err instanceof TRPCClientError ? err.data?.code : undefined
      const message = code === 'BAD_REQUEST' || code === 'PRECONDITION_FAILED' ? (err as Error).message : 'Could not save that. Try again.'
      return { ok: false as const, message }
    }
  })
