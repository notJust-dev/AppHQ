import '@tanstack/react-start/server-only'
import { TRPCClientError } from '@trpc/client'
import { dashboardApi } from '@/server/api'
import { MONTH_PATTERN, withoutAppNames, type Recap } from '@/lib/recap'

/** Private to the visitor, and made fresh each time: the numbers change as sources report. */
export const PRIVATE_HEADERS = { 'cache-control': 'private, no-store' } as const

const refuse = (status: number, message: string) =>
  new Response(message, { status, headers: { ...PRIVATE_HEADERS, 'content-type': 'text/plain; charset=utf-8' } })

/**
 * The recap behind a card or PDF request, or the response that refuses it. The same dashboard
 * access as every server function (server/access.ts): without it, nothing is read. A month must
 * be YYYY-MM; without one, the current recap. `names=hidden` leaves the apps' names out.
 */
export async function recapFor(request: Request): Promise<{ recap: Recap } | { refused: Response }> {
  const api = await dashboardApi()
  if (!api) return { refused: refuse(401, 'Sign in to the dashboard first.') }
  const params = new URL(request.url).searchParams
  const month = params.get('month') ?? undefined
  if (month !== undefined && !MONTH_PATTERN.test(month)) return { refused: refuse(400, 'month must be YYYY-MM.') }
  const names = params.get('names')
  if (names !== null && names !== 'hidden') return { refused: refuse(400, 'names can only be hidden.') }
  try {
    const recap = await api.recap.get.query({ month })
    return { recap: names === 'hidden' ? withoutAppNames(recap) : recap }
  } catch (err) {
    if (err instanceof TRPCClientError) {
      const code = (err.data as { code?: string } | undefined)?.code
      if (code === 'BAD_REQUEST') return { refused: refuse(400, 'There is no recap for that month yet.') }
      if (code === 'FORBIDDEN' || code === 'UNAUTHORIZED') return { refused: refuse(401, 'Sign in to the dashboard first.') }
    }
    throw err
  }
}

export const notFound = () => refuse(404, 'Not found.')
