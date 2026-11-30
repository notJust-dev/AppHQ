import { sql } from 'drizzle-orm'
import { connections } from '../db/schema.js'

/**
 * What a connected account's status says about AppHQ's access to it:
 * - `ok`: it works.
 * - `needs_reauth`: the provider said the authorisation is gone (see each client's
 *   `isAuthProblem`); the account has to be connected again.
 * - `error`: something else failed, such as an outage. Access may well still work.
 */
export type AccessStatus = 'ok' | 'needs_reauth' | 'error'

/** A YouTube channel whose access stays lost this long has its data deleted (YouTube's API policies allow 30 days). */
export const DELETE_AFTER_DAYS = 28
/** How long before that deletion its owners are warned. */
export const WARN_DAYS_BEFORE = 7

const DAY_MS = 86_400_000

/** When the data of a YouTube channel that lost access at `lostAt` is deleted. */
export const deletionDue = (lostAt: Date) => new Date(lostAt.getTime() + DELETE_AFTER_DAYS * DAY_MS)

/** When its owners are warned of that deletion. */
export const warningDue = (lostAt: Date) => new Date(deletionDue(lostAt).getTime() - WARN_DAYS_BEFORE * DAY_MS)

/** The columns of an account that works, or was just connected again: no loss, so no notices. */
export const accessWorks = { accessLostAt: null, lostNoticeSentAt: null, deletionNoticeSentAt: null }

/**
 * The columns to write with a new status. The moment access was first found lost is set once and
 * kept while it stays lost, so the time to the deletion never starts over; access that works
 * clears it. An `error` says nothing either way, so it leaves it as it is.
 */
export function withStatus(status: AccessStatus, now: Date) {
  if (status === 'ok') return { status, ...accessWorks }
  if (status === 'needs_reauth') {
    return { status, accessLostAt: sql`coalesce(${connections.accessLostAt}, ${now.toISOString()}::timestamptz)` }
  }
  return { status }
}
