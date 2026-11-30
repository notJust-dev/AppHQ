import { and, eq } from 'drizzle-orm'
import { linkedAssets } from '../../assets/store.js'
import type { Scope } from '../../organizations/scope.js'
import { connections, type NewMetric } from '../../db/schema.js'
import type { IsoDate } from '../../lib/dates.js'
import { withStatus } from '../access.js'
import { MetaError } from './client.js'

/** Posts younger than this are re-read on every sync; older ones keep their last totals. */
export const FRESH_POST_DAYS = 30
/** How far back posts are listed. */
export const POST_HISTORY_DAYS = 365

/** The Pages or Instagram accounts linked to an app, as their connection rows (tokens, state). */
export const metaConnections = (scope: Scope, provider: string, appId: string) =>
  linkedAssets(scope, provider === 'facebook' ? 'facebook_page' : 'instagram_account', appId).then((rows) =>
    rows.flatMap((row) => (row.connection ? [row.connection] : [])),
  )

/** Sums values per account, metric and day: one row each, which the dashboard sums over accounts. */
export class DailyTotals {
  private readonly totals = new Map<string, number>()

  add(connectionId: string, metric: string, day: IsoDate, value: number) {
    const key = `${connectionId}|${metric}|${day}`
    this.totals.set(key, (this.totals.get(key) ?? 0) + value)
  }

  rows(appId: string, source: string): NewMetric[] {
    return [...this.totals].map(([key, value]) => {
      const [connectionId = '', metric = '', date = ''] = key.split('|')
      return { appId, connectionId, date, source, metric, value }
    })
  }
}

/**
 * Whether a failure is about one optional piece (a metric this Page lacks, one post's insights)
 * rather than the account: those are skipped with a warning instead of failing the account.
 */
export const isPartial = (err: unknown) =>
  err instanceof MetaError && !err.isAuthProblem && !err.isRateLimit

export const describe = (err: unknown) => (err instanceof Error ? err.message : String(err))

export async function markAccount(
  scope: Scope,
  connectionId: string,
  outcome: { ok: true; displayName?: string; now: Date } | { ok: false; err: unknown; now: Date },
) {
  const thisAccount = and(eq(connections.organizationId, scope.organizationId), eq(connections.id, connectionId))
  if (outcome.ok) {
    await scope.run((db) =>
      db
        .update(connections)
        .set({
          ...withStatus('ok', outcome.now),
          lastSyncedAt: outcome.now,
          updatedAt: outcome.now,
          ...(outcome.displayName ? { displayName: outcome.displayName } : {}),
        })
        .where(thisAccount),
    )
    return
  }
  const authProblem = outcome.err instanceof MetaError && outcome.err.isAuthProblem
  await scope.run((db) =>
    db
      .update(connections)
      .set({ ...withStatus(authProblem ? 'needs_reauth' : 'error', outcome.now), updatedAt: outcome.now })
      .where(thisAccount),
  )
}
