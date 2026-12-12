import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APP_COLORS } from '../assets/colors.js'
import { testDatabaseUrl } from '../test/database.js'

/**
 * Migration 0017 on a database with apps in it: each gets a colour, none repeated within an
 * organization before all are in use. Runs on its own throwaway database (made and dropped
 * here), on the server TEST_DATABASE_URL points at.
 *
 * The migration runs as a table owner that doesn't bypass row-level security, as on a host
 * without a superuser, so the rows it has to change are not hidden from it.
 */
const url = testDatabaseUrl()

/** Owns the tables while the migration runs. Invented for tests. */
const MIGRATOR_ROLE = 'apphq_test_colors_migrator'

describe.skipIf(!url)('migration 0017: a colour for every app', () => {
  const name = `app_colors_migration_${process.pid}_test`
  const admin = postgres(url ?? '', { max: 1, onnotice: () => {} })
  const target = new URL(url ?? 'postgres://unused/x_test')
  target.pathname = `/${name}`
  // One connection, so a role set on it holds for everything sent through it.
  const sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
  const db = drizzle(sql)
  const folder = fileURLToPath(new URL('../../drizzle', import.meta.url))
  const before = mkdtempSync(join(tmpdir(), 'apphq-migrations-'))

  beforeAll(async () => {
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`create database "${name}"`)
    await admin.unsafe(`
      do $$ begin
        create role ${MIGRATOR_ROLE} nologin;
      exception when duplicate_object or unique_violation then null;
      end $$`)

    // The migrations as they were before this one: 0000 to 0016.
    cpSync(folder, before, { recursive: true })
    const journalPath = join(before, 'meta', '_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] }
    journal.entries = journal.entries.filter((entry) => entry.idx <= 16)
    writeFileSync(journalPath, JSON.stringify(journal))
    await migrate(db, { migrationsFolder: before })

    // One organization with more apps than there are colours, and one with a few. Invented.
    for (const [slug, count] of [['many', APP_COLORS.length + 2], ['few', 3]] as const) {
      const [org] = await sql<{ id: string }[]>`insert into organization (name, slug) values (${slug}, ${slug}) returning id`
      for (let i = 0; i < count; i++) await sql`insert into apps (organization_id, name) values (${org!.id}, ${`App ${i}`})`
      await sql`insert into apps (organization_id, name, kind) values (${org!.id}, 'Shared accounts', 'portfolio')`
    }

    // Hand the database to an owner without bypass, and run what the API runs when it boots.
    await admin.unsafe(`alter database "${name}" owner to ${MIGRATOR_ROLE}`)
    await sql.unsafe(`alter schema drizzle owner to ${MIGRATOR_ROLE}`)
    await sql.unsafe(`alter table drizzle.__drizzle_migrations owner to ${MIGRATOR_ROLE}`)
    for (const { tablename } of await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public'`) {
      await sql.unsafe(`alter table "${tablename}" owner to ${MIGRATOR_ROLE}`)
    }
    await sql.unsafe(`set role ${MIGRATOR_ROLE}`)
    await migrate(db, { migrationsFolder: folder })
    await sql.unsafe('reset role')
  })

  afterAll(async () => {
    await sql.end()
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`drop role if exists ${MIGRATOR_ROLE}`).catch(() => undefined)
    await admin.end()
    rmSync(before, { recursive: true, force: true })
  })

  const colorsOf = async (slug: string, kind: string) =>
    (
      await sql<{ color: string | null }[]>`
        select apps.color from apps join organization o on o.id = apps.organization_id where o.slug = ${slug} and apps.kind = ${kind}`
    ).map((row) => row.color)

  it('gives every app a colour, none twice before all are in use', async () => {
    const few = await colorsOf('few', 'app')
    expect(few).toHaveLength(3)
    expect(new Set(few).size).toBe(3)
    const many = await colorsOf('many', 'app')
    expect(many).toHaveLength(APP_COLORS.length + 2)
    expect([...new Set(many)].sort()).toEqual([...APP_COLORS].sort())
  })

  it('leaves the portfolio without one', async () => {
    expect([...(await colorsOf('few', 'portfolio')), ...(await colorsOf('many', 'portfolio'))]).toEqual([null, null])
  })

  it('keeps row-level security forced on apps', async () => {
    const [table] = await sql`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'apps'`
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true })
  })
})
