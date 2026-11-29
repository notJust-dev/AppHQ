import { sql } from 'drizzle-orm'
import { ASSET_KINDS, type AssetKind } from '../assets/kinds.js'
import type { Asset } from '../db/schema.js'
import type { Scope } from '../organizations/scope.js'

/**
 * Moves a social account's daily numbers to the app it was just given, in the caller's unit of
 * work, so they follow the account as its posts do. Only the account's own rows move: a row
 * without an account is a sum of several and stays where it is. Should the app already hold a
 * row of the account for the same key, the moved row replaces it, so the account never counts on
 * two apps. Unlinking moves nothing; the rows wait on their app until the account goes elsewhere.
 */
export async function moveAccountNumbers(scope: Scope, asset: Pick<Asset, 'kind' | 'connectionId'>, appId: string) {
  const kind = ASSET_KINDS[asset.kind as AssetKind]
  if (!kind?.social || !asset.connectionId) return
  const { organizationId } = scope
  const account = sql`organization_id = ${organizationId} and connection_id = ${asset.connectionId} and source = ${kind.provider}`
  await scope.run(async (tx) => {
    // The rows that leave: on another app, and the latest one per key if there are several.
    const leaving = sql`
      select id, date, metric, dimension from (
        select id, date, metric, dimension,
          row_number() over (partition by date, metric, dimension order by updated_at desc, id) as n
        from metric_daily where ${account} and app_id <> ${appId}
      ) ranked where n = 1`
    await tx.execute(sql`
      delete from metric_daily target using (${leaving}) moving
      where target.organization_id = ${organizationId} and target.connection_id = ${asset.connectionId}
        and target.source = ${kind.provider}
        and target.id <> moving.id
        and (target.date, target.metric, target.dimension) = (moving.date, moving.metric, moving.dimension)`)
    await tx.execute(sql`update metric_daily set app_id = ${appId}, updated_at = now() where ${account} and app_id <> ${appId}`)
  })
}
