import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { MONTH_PATTERN } from '@/lib/recap'
import { requireDashboardAccess } from './auth'

/** The monthly recap of the whole portfolio: the current one, or the month named. */
export const getRecapFn = createServerFn({ method: 'GET' })
  .middleware([requireDashboardAccess])
  .validator(z.object({ month: z.string().regex(MONTH_PATTERN).optional() }))
  .handler(({ data, context }) => context.api.recap.get.query(data))
