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
 * Migration 0014 on a database in the shape before it: an account that had already lost access
 * counts from the migration, so the time to a YouTube channel's deletion starts then and not at
 * some older moment, and nothing else changes. Runs on its own throwaway database (made and
 * dropped here), on the server TEST_DATABASE_URL points at, as a table owner that doesn't bypass
 * row-level security.
 */
const url = testDatabaseUrl()

/** Owns the tables while the migration runs. Invented for tests; not the one of 0013's test, which may run at the same time. */
const MIGRATOR_ROLE = 'apphq_test_migrator_0014'

describe.skipIf(!url)('migration 0014: when access was lost', () => {
  const server = new URL(url ?? 'postgres://unused/x_test')
  const name = `access_lost_migration_${process.pid}_test`
  const admin = postgres(url ?? '', { max: 1, onnotice: () => {} })
  const target = new URL(server)
  target.pathname = `/${name}`
  // One connection, so a role set on it holds for everything sent through it.
  const sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
  const db = drizzle(sql)
  const before = mkdtempSync(join(tmpdir(), 'apphq-migrations-'))
  let migratedAt = new Date()

  beforeAll(async () => {
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`create database "${name}"`)
    await admin.unsafe(`
      do $$ begin
        create role ${MIGRATOR_ROLE} nologin;
      exception when duplicate_object or unique_violation then null;
      end $$`)

    // The migrations as they were before this one: 0000 to 0013.
    const folder = fileURLToPath(new URL('../../drizzle', import.meta.url))
    cpSync(folder, before, { recursive: true })
    const journalPath = join(before, 'meta', '_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] }
    journal.entries = journal.entries.filter((entry) => entry.idx <= 13)
    expect(journal.entries.at(-1)?.tag).toBe('0013_metrics_per_account')
    writeFileSync(journalPath, JSON.stringify(journal))
    await migrate(db, { migrationsFolder: before })

    // Rows in the old shape, written with the test login (which bypasses row-level security).
    const [org] = await sql<{ id: string }[]>`insert into organization (name, slug) values ('First', 'first') returning id`
    await sql`insert into connections (organization_id, provider, external_account_id, status, updated_at) values
      (${org!.id}, 'youtube', 'UC-lost', 'needs_reauth', '2026-01-01T00:00:00Z'),
      (${org!.id}, 'youtube', 'UC-fine', 'ok', '2026-01-01T00:00:00Z'),
      (${org!.id}, 'tiktok', 'open-id-failing', 'error', '2026-01-01T00:00:00Z')`

    await admin.unsafe(`alter database "${name}" owner to ${MIGRATOR_ROLE}`)
    await sql.unsafe(`alter schema drizzle owner to ${MIGRATOR_ROLE}`)
    await sql.unsafe(`alter table drizzle.__drizzle_migrations owner to ${MIGRATOR_ROLE}`)
    for (const { tablename } of await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public'`) {
      await sql.unsafe(`alter table "${tablename}" owner to ${MIGRATOR_ROLE}`)
    }
    await sql.unsafe(`set role ${MIGRATOR_ROLE}`)
    migratedAt = new Date()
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

  it('counts an account that already lost access from the migration, and no other', async () => {
    const rows = await sql<{ external_account_id: string; access_lost_at: string | null; lost_notice_sent_at: string | null }[]>`
      select external_account_id, access_lost_at, lost_notice_sent_at from connections`
    const found = rows.map((row) => [row.external_account_id, row.access_lost_at !== null, row.lost_notice_sent_at])
    expect(found.sort()).toEqual([
      ['UC-fine', false, null],
      ['UC-lost', true, null],
      ['open-id-failing', false, null],
    ])
    const lost = rows.find((row) => row.external_account_id === 'UC-lost')!.access_lost_at!
    expect(new Date(lost).getTime()).toBeGreaterThanOrEqual(migratedAt.getTime() - 60_000)
  })

  it('keeps row-level security forced on connections', async () => {
    const [table] = await sql`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'connections'`
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
  })
})
