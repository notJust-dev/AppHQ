import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import type { Connector } from '../connectors/types.js'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { connections, organization } from '../db/schema.js'
import { createSecrets } from '../lib/crypto.js'
import type { Logger } from '../lib/logger.js'
import { organizationExists, removeOrganization } from '../organizations/delete.js'
import type { Scope } from '../organizations/scope.js'
import { testDatabaseUrl } from '../test/database.js'
import { housekeepDueOrganizations } from './housekeeping.js'
import { syncDueOrganizations } from './schedule.js'

/**
 * The scheduled walks read the list of organizations once, then visit each in turn; one deleted in
 * between is skipped quietly, not counted or reported as a failure. Each walk visits every
 * organization, so this runs on its own throwaway database (made and dropped here), on the server
 * TEST_DATABASE_URL points at. Names and tokens are invented.
 */
const url = testDatabaseUrl()

describe.skipIf(!url)('the scheduled walks and an organization deleted on the way', () => {
  const name = `walks_${process.pid}_test`
  const admin = postgres(url ?? '', { max: 1, onnotice: () => {} })
  const target = new URL(url ?? 'postgres://unused/x_test')
  target.pathname = `/${name}`
  let db: ReturnType<typeof createDb>['db']
  let sql: ReturnType<typeof createDb>['sql']
  const secrets = createSecrets('f'.repeat(64))
  const errors: string[] = []
  const log: Logger = { info: () => {}, warn: () => {}, error: (message: string) => void errors.push(message) }

  /** Two organizations, the second made later, so a walk visits the first before it. */
  async function pair(label: string) {
    const [first] = await db.insert(organization).values({ name: `First ${label}`, slug: `first-${label}`, createdAt: new Date(Date.now() - 1_000) }).returning()
    const [second] = await db.insert(organization).values({ name: `Second ${label}`, slug: `second-${label}` }).returning()
    return { first: first!.id, second: second!.id }
  }
  const remove = (organizationId: string) => db.transaction((tx) => removeOrganization(tx, organizationId))

  beforeAll(async () => {
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`create database "${name}"`)
    ;({ db, sql } = createDb(target.toString()))
    await runMigrations({ db, sql })
  })

  afterAll(async () => {
    await sql?.end()
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.end()
  })

  it('the sync schedule skips an organization deleted after the list was read', async () => {
    const { first, second } = await pair('sync')
    // Working in the first organization, the sync finds the second deleted meanwhile.
    const deleter = {
      source: 'walk-test',
      scope: 'account',
      isConfigured: async (scope: Scope) => {
        if (scope.organizationId === first) await remove(second)
        return false
      },
      sync: async () => ({ rowsWritten: 0 }),
    } as unknown as Connector
    errors.length = 0

    const result = await syncDueOrganizations({ db, sql, log, secrets }, { connectors: [deleter], intervalMs: 3_600_000 })
    expect(await organizationExists(db, second)).toBe(false)
    // The dashboard's own organization and the first ran; the second is neither run nor failed.
    expect(result).toEqual({ ran: 2, failed: 0 })
    expect(errors.filter((message) => message.includes('failed'))).toEqual([])
  })

  it('the daily housekeeping skips an organization deleted after the list was read', async () => {
    const { first, second } = await pair('housekeeping')
    await db.insert(connections).values({ organizationId: first, provider: 'youtube', externalAccountId: 'UC-walk', refreshTokenEnc: secrets.encrypt('yt-walk') })
    // While the first organization's channel is being checked, the second is deleted.
    let deleted = false
    const fetch = (async () => {
      if (!deleted) {
        deleted = true
        await remove(second)
      }
      return new Response(JSON.stringify({ error: 'server_error' }), { status: 503 })
    }) as unknown as typeof globalThis.fetch
    const env = { GOOGLE_OAUTH_CLIENT_ID: 'test-google-client', GOOGLE_OAUTH_CLIENT_SECRET: 'test-google-secret' } as NodeJS.ProcessEnv
    errors.length = 0

    const result = await housekeepDueOrganizations({ db, sql, log, secrets, fetch, env, sleep: async () => {}, outbox: null, publicUrl: null })
    expect(deleted).toBe(true)
    expect(await organizationExists(db, second)).toBe(false)
    // The dashboard's own organization, the one left from the test above, and the first.
    expect(result).toEqual({ ran: 3, failed: 0 })
    expect(errors.filter((message) => message.includes('housekeeping of an organization failed'))).toEqual([])
  })
})
