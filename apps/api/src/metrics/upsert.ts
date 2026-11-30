import { and, eq, isNull, sql } from 'drizzle-orm'
import type { Scope } from '../organizations/scope.js'
import { metricDaily, type NewMetric } from '../db/schema.js'

const CHUNK = 1000

const KEY = [
  metricDaily.organizationId,
  metricDaily.appId,
  metricDaily.date,
  metricDaily.source,
  metricDaily.metric,
  metricDaily.dimension,
]

/**
 * Writes one organization's metric rows, replacing any existing value for the same app, day, source, metric,
 * dimension and account. This is what makes every connector safe to re-run over the same date range.
 *
 * A row with an account also removes the row without one for the same key, in the same unit of work: that row
 * was the sum of the app's accounts, stored before numbers were kept per account, and would count twice.
 */
export async function upsertMetrics(
  scope: Scope,
  rows: NewMetric[],
): Promise<number> {
  const { organizationId } = scope
  if (rows.length === 0) return 0
  const perAccount = rows.filter((row) => row.connectionId)
  const combined = rows.filter((row) => !row.connectionId)
  await scope.run(async (db) => {
    for (let i = 0; i < perAccount.length; i += CHUNK) {
      const chunk = perAccount.slice(i, i + CHUNK)
      // Accounts of one app share their keys; each key is listed once.
      const keys = new Map(
        chunk.map((row) => {
          const dimension = row.dimension ?? ''
          return [`${row.appId}|${row.date}|${row.source}|${row.metric}|${dimension}`, { ...row, dimension }]
        }),
      )
      const listed = sql.join(
        [...keys.values()].map(
          (row) => sql`(${row.appId}::uuid, ${row.date}::date, ${row.source}, ${row.metric}, ${row.dimension})`,
        ),
        sql`, `,
      )
      await db
        .delete(metricDaily)
        .where(
          and(
            eq(metricDaily.organizationId, organizationId),
            isNull(metricDaily.connectionId),
            sql`(${metricDaily.appId}, ${metricDaily.date}, ${metricDaily.source}, ${metricDaily.metric}, ${metricDaily.dimension}) in (${listed})`,
          ),
        )
      await db
        .insert(metricDaily)
        .values(chunk.map((row) => ({ ...row, organizationId })))
        .onConflictDoUpdate({
          target: [metricDaily.connectionId, ...KEY],
          targetWhere: sql`connection_id is not null`,
          set: { value: sql`excluded.value`, updatedAt: sql`now()` },
        })
    }
    for (let i = 0; i < combined.length; i += CHUNK) {
      await db
        .insert(metricDaily)
        .values(combined.slice(i, i + CHUNK).map((row) => ({ ...row, connectionId: null, organizationId })))
        .onConflictDoUpdate({
          target: KEY,
          targetWhere: sql`connection_id is null`,
          set: { value: sql`excluded.value`, updatedAt: sql`now()` },
        })
    }
  })
  return rows.length
}
