import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testDatabaseUrl } from '../test/database.js'

/**
 * Migration 0013 on a database in the shape before it, with rows in it: a social row is given to
 * the app's account where the app has exactly one of that source, and every other row stays
 * without one, nothing lost and no total changed. Runs on its own throwaway database (made and
 * dropped here), on the server TEST_DATABASE_URL points at.
 *
 * The migration runs as a table owner that doesn't bypass row-level security, as on a host
 * without a superuser, so the rows it has to change are not hidden from it.
 */
const url = testDatabaseUrl()

/** Owns the tables while the migration runs. Invented for tests. */
const MIGRATOR_ROLE = 'apphq_test_migrator'

describe.skipIf(!url)('migration 0013: daily numbers per connected account', () => {
  const server = new URL(url ?? 'postgres://unused/x_test')
  const name = `metrics_per_account_migration_${process.pid}_test`
  const admin = postgres(url ?? '', { max: 1, onnotice: () => {} })
  const target = new URL(server)
  target.pathname = `/${name}`
  // One connection, so a role set on it holds for everything sent through it.
  const sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
  const db = drizzle(sql)
  const before = mkdtempSync(join(tmpdir(), 'apphq-migrations-'))
  const ids: Record<string, string> = {}
  let rowCount = 0

  const TOTALS = [
    { name: 'Elsewhere', source: 'facebook', total: 9 },
    { name: 'Loose', source: 'instagram', total: 40 },
    { name: 'Pair', source: 'tiktok', total: 970 },
    { name: 'Solo', source: 'app_store', total: 5 },
    { name: 'Solo', source: 'instagram', total: 520 },
  ]
  const totalsByApp = () =>
    sql`select apps.name, m.source, sum(m.value)::float as total from metric_daily m join apps on apps.id = m.app_id
        group by apps.name, m.source order by apps.name, m.source`

  beforeAll(async () => {
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`create database "${name}"`)
    await admin.unsafe(`
      do $$ begin
        create role ${MIGRATOR_ROLE} nologin;
      exception when duplicate_object or unique_violation then null;
      end $$`)

    // The migrations as they were before this one: 0000 to 0012.
    const folder = fileURLToPath(new URL('../../drizzle', import.meta.url))
    cpSync(folder, before, { recursive: true })
    const journalPath = join(before, 'meta', '_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] }
    journal.entries = journal.entries.filter((entry) => entry.idx <= 12)
    expect(journal.entries.at(-1)?.tag).toBe('0012_row_level_security')
    writeFileSync(journalPath, JSON.stringify(journal))
    await migrate(db, { migrationsFolder: before })

    // Rows in the old shape, written with the test login (which bypasses row-level security).
    // Invented values only.
    const [first] = await sql<{ id: string }[]>`insert into organization (name, slug) values ('First', 'first') returning id`
    const [second] = await sql<{ id: string }[]>`insert into organization (name, slug) values ('Second', 'second') returning id`
    const org = first!.id
    const app = async (organizationId: string, appName: string) => {
      const [row] = await sql<{ id: string }[]>`insert into apps (organization_id, name) values (${organizationId}, ${appName}) returning id`
      return row!.id
    }
    const account = async (organizationId: string, provider: string, externalId: string) => {
      const [row] = await sql<{ id: string }[]>`
        insert into connections (organization_id, provider, external_account_id) values (${organizationId}, ${provider}, ${externalId}) returning id`
      return row!.id
    }
    const asset = (organizationId: string, kind: string, externalId: string, appId: string | null, connectionId: string | null) =>
      sql`insert into assets (organization_id, kind, external_id, name, app_id, connection_id)
          values (${organizationId}, ${kind}, ${externalId}, ${externalId}, ${appId}, ${connectionId})`

    ids.solo = await app(org, 'Solo')
    ids.pair = await app(org, 'Pair')
    ids.loose = await app(org, 'Loose')
    ids.elsewhere = await app(second!.id, 'Elsewhere')
    ids.ig = await account(org, 'instagram', 'ig-1')
    ids.tiktokOne = await account(org, 'tiktok', 'open-id-1')
    ids.tiktokTwo = await account(org, 'tiktok', 'open-id-2')
    ids.unlinked = await account(org, 'tiktok', 'open-id-3')
    ids.page = await account(second!.id, 'facebook', 'page-1')
    // Solo: one Instagram account, and an App Store listing (one account per organization).
    await asset(org, 'instagram_account', 'ig-1', ids.solo, ids.ig)
    await asset(org, 'ios_app', '1000000001', ids.solo, null)
    // Pair: two TikTok accounts summed into one row a day.
    await asset(org, 'tiktok_account', 'open-id-1', ids.pair, ids.tiktokOne)
    await asset(org, 'tiktok_account', 'open-id-2', ids.pair, ids.tiktokTwo)
    // Not given to any app yet.
    await asset(org, 'tiktok_account', 'open-id-3', null, ids.unlinked)
    // Loose: an Instagram asset whose account is gone.
    await asset(org, 'instagram_account', 'ig-gone', ids.loose, null)
    // Another organization's only Facebook Page.
    await asset(second!.id, 'facebook_page', 'page-1', ids.elsewhere, ids.page)

    const metric = (organizationId: string, appId: string, date: string, source: string, metricName: string, value: number) =>
      sql`insert into metric_daily (organization_id, app_id, date, source, metric, value)
          values (${organizationId}, ${appId}, ${date}, ${source}, ${metricName}, ${value})`
    await metric(org, ids.solo, '2026-10-01', 'instagram', 'views', 100)
    await metric(org, ids.solo, '2026-10-02', 'instagram', 'views', 120)
    await metric(org, ids.solo, '2026-10-02', 'instagram', 'followers', 300)
    await metric(org, ids.solo, '2026-10-01', 'app_store', 'downloads', 5)
    await metric(org, ids.pair, '2026-10-01', 'tiktok', 'views', 70)
    await metric(org, ids.pair, '2026-10-01', 'tiktok', 'followers', 900)
    await metric(org, ids.loose, '2026-10-01', 'instagram', 'views', 40)
    await metric(second!.id, ids.elsewhere, '2026-10-01', 'facebook', 'views', 9)

    const [count] = await sql<{ n: number }[]>`select count(*)::int as n from metric_daily`
    rowCount = count!.n
    expect(await totalsByApp()).toEqual(TOTALS)

    // Hand the database to an owner without bypass, and run what the API runs when it boots.
    await admin.unsafe(`alter database "${name}" owner to ${MIGRATOR_ROLE}`)
    await sql.unsafe(`alter schema drizzle owner to ${MIGRATOR_ROLE}`)
    await sql.unsafe(`alter table drizzle.__drizzle_migrations owner to ${MIGRATOR_ROLE}`)
    for (const { tablename } of await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public'`) {
      await sql.unsafe(`alter table "${tablename}" owner to ${MIGRATOR_ROLE}`)
    }
    await sql.unsafe(`set role ${MIGRATOR_ROLE}`)
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) })
    await sql.unsafe('reset role')
  })

  afterAll(async () => {
    await sql.end()
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`drop role if exists ${MIGRATOR_ROLE}`).catch(() => undefined)
    await admin.end()
    rmSync(before, { recursive: true, force: true })
  })

  it('gives an app’s rows of a source to its account when it has exactly one', async () => {
    const rows = await sql<{ name: string; source: string; metric: string; connection_id: string | null }[]>`
      select apps.name, m.source, m.metric, m.connection_id from metric_daily m join apps on apps.id = m.app_id
      order by apps.name, m.source, m.metric, m.date`
    expect(rows).toEqual([
      { name: 'Elsewhere', source: 'facebook', metric: 'views', connection_id: ids.page },
      // The account is gone, so there is no one to give the row to.
      { name: 'Loose', source: 'instagram', metric: 'views', connection_id: null },
      // Two accounts: their sum can't be split.
      { name: 'Pair', source: 'tiktok', metric: 'followers', connection_id: null },
      { name: 'Pair', source: 'tiktok', metric: 'views', connection_id: null },
      // Not a social source: left as it was.
      { name: 'Solo', source: 'app_store', metric: 'downloads', connection_id: null },
      { name: 'Solo', source: 'instagram', metric: 'followers', connection_id: ids.ig },
      { name: 'Solo', source: 'instagram', metric: 'views', connection_id: ids.ig },
      { name: 'Solo', source: 'instagram', metric: 'views', connection_id: ids.ig },
    ])
  })

  it('keeps every row and every total, each with an id of its own', async () => {
    const [count] = await sql<{ n: number; ids: number }[]>`select count(*)::int as n, count(distinct id)::int as ids from metric_daily`
    expect(count).toEqual({ n: rowCount, ids: rowCount })
    const [key] = await sql<{ columns: string }[]>`
      select pg_get_constraintdef(oid) as columns from pg_constraint where conrelid = 'metric_daily'::regclass and contype = 'p'`
    expect(key?.columns).toBe('PRIMARY KEY (id)')
    expect(await totalsByApp()).toEqual(TOTALS)
  })

  it('keeps row-level security forced on the tables it changed', async () => {
    const tables = await sql`
      select relname, relrowsecurity, relforcerowsecurity from pg_class
      where relname in ('metric_daily', 'assets') order by relname`
    expect(tables).toEqual([
      { relname: 'assets', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'metric_daily', relrowsecurity: true, relforcerowsecurity: true },
    ])
    const [policy] = await sql<{ check: string }[]>`
      select pg_get_expr(polwithcheck, polrelid) as check from pg_policy where polname = 'metric_daily_organization'`
    expect(policy?.check).toContain('connection_id IS NULL')
  })

  it('allows one row per key without an account, and one per key and account', async () => {
    const [org] = await sql<{ id: string }[]>`select id from organization where slug = 'first'`
    const insert = (connectionId: string | null, value: number) =>
      sql`insert into metric_daily (organization_id, app_id, connection_id, date, source, metric, value)
          values (${org!.id}, ${ids.pair!}, ${connectionId}, '2026-10-05', 'tiktok', 'views', ${value})`
    await insert(null, 1)
    await expect(insert(null, 2)).rejects.toThrow(/metric_daily_combined_idx/)
    await insert(ids.tiktokOne!, 3)
    await insert(ids.tiktokTwo!, 4)
    await expect(insert(ids.tiktokOne!, 5)).rejects.toThrow(/metric_daily_account_idx/)
    await sql`delete from metric_daily where date = '2026-10-05'`
  })

  it('removes an account’s numbers with its connection', async () => {
    await sql`delete from assets where connection_id = ${ids.ig!}`
    await sql`delete from connections where id = ${ids.ig!}`
    const rows = await sql`select metric from metric_daily where app_id = ${ids.solo!} order by metric`
    expect(rows).toEqual([{ metric: 'downloads' }])
  })
})
