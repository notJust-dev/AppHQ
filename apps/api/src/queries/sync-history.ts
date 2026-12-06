import { and, desc, eq, inArray } from 'drizzle-orm'
import { apps, syncRuns } from '../db/schema.js'
import type { Scope } from '../organizations/scope.js'
import { SCHEDULED } from '../sync/schedule.js'

/**
 * How the organization's data is kept fresh: how often the API syncs by itself (0 when it does
 * not), when the last scheduled sync started and how it went, and roughly when the next is due.
 * The schedule checks every few minutes, so the next sync starts a little after `nextAt`.
 */
export async function getSyncSchedule(scope: Scope, everyHours: number) {
  const runs = await scope.run((db) =>
    db
      .select({ status: syncRuns.status, startedAt: syncRuns.startedAt })
      .from(syncRuns)
      .where(and(eq(syncRuns.organizationId, scope.organizationId), eq(syncRuns.source, SCHEDULED)))
      .orderBy(desc(syncRuns.startedAt))
      .limit(20),
  )
  const last = runs[0] ?? null
  // Only a sync that finished counts towards the next one; see isDue in sync/schedule.ts.
  const lastOk = runs.find((run) => run.status === 'ok')
  const nextAt =
    everyHours > 0 && lastOk ? new Date(lastOk.startedAt.getTime() + everyHours * 3_600_000).toISOString() : null
  return {
    everyHours,
    last: last ? { status: last.status, startedAt: last.startedAt.toISOString() } : null,
    nextAt,
  }
}

/** The latest sync runs of some data sources, newest first, with the app each was for. */
export async function listSyncRuns(scope: Scope, options: { sources: string[]; limit: number }) {
  const rows = await scope.run((db) =>
    db
      .select({
        id: syncRuns.id,
        source: syncRuns.source,
        appName: apps.name,
        status: syncRuns.status,
        rowsWritten: syncRuns.rowsWritten,
        error: syncRuns.error,
        startedAt: syncRuns.startedAt,
        finishedAt: syncRuns.finishedAt,
      })
      .from(syncRuns)
      .leftJoin(apps, eq(apps.id, syncRuns.appId))
      .where(and(eq(syncRuns.organizationId, scope.organizationId), inArray(syncRuns.source, options.sources)))
      .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
      .limit(options.limit),
  )
  return rows.map((run) => ({
    ...run,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  }))
}
