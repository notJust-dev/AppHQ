import { createServerFn } from '@tanstack/react-start'
import { TRPCClientError } from '@trpc/client'
import { z } from 'zod'
import { accountApi, publicApi } from '@/server/api'
import { hasAccountCookie } from '@/server/accounts'

export type SignInProvider = 'google' | 'github'

export interface AccountView {
  email: string
  name: string
  accessStatus: 'requested' | 'approved' | null
  accessRequestedAt: string | null
}

/**
 * Public: how people can sign in here (no provider and no email when accounts are off), and the
 * visitor's own account when they are signed in to one. It never says anything about anyone else,
 * and grants nothing: dashboard access is decided in server/access.ts. If the API can't be
 * reached, the visitor is treated as signed out, so the public pages still load.
 */
export const getAccountFn = createServerFn({ method: 'GET' }).handler(async () => {
  const { providers, email }: { providers: SignInProvider[]; email: boolean } = await publicApi()
    .account.config.query()
    .catch(() => ({ providers: [], email: false }))
  if ((providers.length === 0 && !email) || !hasAccountCookie()) return { providers, email, account: null }
  const account: AccountView | null = await accountApi()
    .account.get.query()
    .catch(() => null)
  return { providers, email, account }
})

/** What deleting the visitor's own account would do: which organizations go with it, or why it can't yet. */
export const getDeletionPlanFn = createServerFn({ method: 'GET' }).handler(async () => {
  const plan: { deletes: string[]; leaves: string[]; refused: string | null } = await accountApi().account.deletionPlan.query()
  return plan
})

/**
 * Deletes the visitor's own account, confirmed by its address. The API words its refusals for
 * the person; the browser signs out afterwards, which clears the cookies of the session that is gone.
 */
export const deleteAccountFn = createServerFn({ method: 'POST' })
  .validator(z.object({ email: z.string().max(254) }))
  .handler(async ({ data }) => {
    try {
      return { ok: true as const, ...(await accountApi().account.delete.mutate(data)) }
    } catch (err) {
      if (err instanceof TRPCClientError) {
        const code: unknown = err.data?.code
        if (code === 'BAD_REQUEST') return { ok: false as const, message: err.message }
        if (code === 'UNAUTHORIZED') return { ok: false as const, message: 'Sign in again, then delete your account.' }
      }
      return { ok: false as const, message: 'Could not reach the server. Try again.' }
    }
  })

/** For a signed-in account only: the API checks its session. Asking again changes nothing. */
export const requestAccessFn = createServerFn({ method: 'POST' }).handler(async () => {
  try {
    return { ok: true as const, account: (await accountApi().account.requestAccess.mutate()) as AccountView }
  } catch (err) {
    const signedOut = err instanceof TRPCClientError && err.data?.code === 'UNAUTHORIZED'
    return { ok: false as const, message: signedOut ? 'Sign in again, then ask.' : 'Could not reach the server. Try again.' }
  }
})
