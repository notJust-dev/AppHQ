import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '../db/client.js'
import * as schema from '../db/schema.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeOrganization } from './delete.js'
import { TENANT_TABLES } from './tenancy.js'

/**
 * `removeOrganization` as production runs it: as a login that owns the tables and does not
 * bypass row-level security, so FORCE holds it to the policies. The other tests use a superuser,
 * which bypasses them. Deleting an organization and deleting an account both delete through it.
 * Runs on its own throwaway database (made and dropped here), on the server TEST_DATABASE_URL
 * points at. Names and values are invented.
 */
const url = testDatabaseUrl()

/** Owns the tables, without bypass. Invented for tests; not the role of any other test file. */
const OWNER_ROLE = 'apphq_test_owner_delete'

describe.skipIf(!url)('deleting an organization under row-level security', () => {
  const server = new URL(url ?? 'postgres://unused/x_test')
  const name = `delete_rls_${process.pid}_test`
  const admin = postgres(url ?? '', { max: 1, onnotice: () => {} })
  const target = new URL(server)
  target.pathname = `/${name}`
  // One connection, so the role set on it holds for everything sent through it.
  const sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
  const db = drizzle(sql, { schema }) as unknown as Db
  const ids: Record<'doomed' | 'kept', string> = { doomed: '', kept: '' }

  /** One row in every organization table, and a member, an invitation and a session working in it. */
  async function fill(organizationId: string, label: string, userId: string) {
    const [app] = await sql<{ id: string }[]>`insert into apps (organization_id, name) values (${organizationId}, ${`App ${label}`}) returning id`
    const [connection] = await sql<{ id: string }[]>`
      insert into connections (organization_id, provider, external_account_id) values (${organizationId}, 'tiktok', ${`open-id-${label}`}) returning id`
    await sql`insert into assets (organization_id, kind, external_id, name, app_id, connection_id)
      values (${organizationId}, 'tiktok_account', ${`open-id-${label}`}, ${`@${label}`}, ${app!.id}, ${connection!.id})`
    await sql`insert into metric_daily (organization_id, app_id, connection_id, date, source, metric, value)
      values (${organizationId}, ${app!.id}, ${connection!.id}, '2026-11-01', 'tiktok', 'views', 3)`
    const [post] = await sql<{ id: string }[]>`
      insert into posts (organization_id, platform, external_id, app_id, connection_id, published_at)
      values (${organizationId}, 'tiktok', ${`video-${label}`}, ${app!.id}, ${connection!.id}, '2026-11-01') returning id`
    await sql`insert into post_snapshots (organization_id, post_id, date, views, likes, comments, shares)
      values (${organizationId}, ${post!.id}, '2026-11-01', 1, 0, 0, 0)`
    await sql`insert into reviews (organization_id, app_id, store, external_id, rating, created_at)
      values (${organizationId}, ${app!.id}, 'app_store', ${`review-${label}`}, 5, '2026-11-01')`
    await sql`insert into review_settings (organization_id, reply_instructions) values (${organizationId}, 'Sign off as the test team.')`
    await sql`insert into reply_templates (organization_id, name, body) values (${organizationId}, 'Thanks', 'Invented reply')`
    await sql`insert into sync_runs (organization_id, source, app_id, status) values (${organizationId}, 'tiktok', ${app!.id}, 'ok')`
    await sql`insert into member (organization_id, user_id, role) values (${organizationId}, ${userId}, 'owner')`
    await sql`insert into invitation (organization_id, email, role, expires_at, inviter_id)
      values (${organizationId}, ${`invited-${label}@example.com`}, 'member', now() + interval '1 day', ${userId})`
    await sql`insert into session (token, expires_at, user_id, updated_at, active_organization_id)
      values (${`token-${label}`}, now() + interval '1 day', ${userId}, now(), ${organizationId})`
  }

  /** Rows per organization table, read past row-level security by the superuser login. */
  async function counts(organizationId: string) {
    const found: Record<string, number> = {}
    for (const table of TENANT_TABLES) {
      const [row] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where organization_id = $1`, [organizationId])
      found[table] = row!.n
    }
    for (const table of ['member', 'invitation']) {
      const [row] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where organization_id = $1`, [organizationId])
      found[table] = row!.n
    }
    const [own] = await sql<{ n: number }[]>`select count(*)::int as n from organization where id = ${organizationId}`
    const [working] = await sql<{ n: number }[]>`select count(*)::int as n from session where active_organization_id = ${organizationId}`
    return { ...found, organization: own!.n, session: working!.n }
  }

  beforeAll(async () => {
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`create database "${name}"`)
    await admin.unsafe(`
      do $$ begin
        create role ${OWNER_ROLE} nologin;
      exception when duplicate_object or unique_violation then null;
      end $$`)
    await migrate(drizzle(sql), { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) })

    const [person] = await sql<{ id: string }[]>`
      insert into "user" (name, email, email_verified) values ('Invented', 'delete-rls@example.com', true) returning id`
    for (const label of ['doomed', 'kept'] as const) {
      const [org] = await sql<{ id: string }[]>`insert into organization (name, slug) values (${label}, ${label}) returning id`
      ids[label] = org!.id
      await fill(org!.id, label, person!.id)
    }

    // Hand the tables to an owner without bypass, as on a host without a superuser.
    for (const { tablename } of await sql<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public'`) {
      await sql.unsafe(`alter table "${tablename}" owner to ${OWNER_ROLE}`)
    }
  })

  afterAll(async () => {
    await sql.end()
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`drop role if exists ${OWNER_ROLE}`).catch(() => undefined)
    await admin.end()
  })

  it('the owner sees nothing of an organization without its setting: row-level security holds it', async () => {
    await sql.unsafe(`set role ${OWNER_ROLE}`)
    try {
      const [row] = await sql<{ n: number }[]>`select count(*)::int as n from apps`
      expect(row!.n).toBe(0)
    } finally {
      await sql.unsafe('reset role')
    }
  })

  it('deletes every row of the organization in every table, and nothing of the other', async () => {
    const doomedBefore = await counts(ids.doomed)
    expect(Object.values(doomedBefore).every((n) => n > 0)).toBe(true)
    const keptBefore = await counts(ids.kept)

    await sql.unsafe(`set role ${OWNER_ROLE}`)
    try {
      await db.transaction((tx) => removeOrganization(tx, ids.doomed))
    } finally {
      await sql.unsafe('reset role')
    }

    const doomedAfter = await counts(ids.doomed)
    expect(Object.values(doomedAfter).every((n) => n === 0)).toBe(true)
    expect(await counts(ids.kept)).toEqual(keptBefore)
    // The session that worked there stays, without it.
    const [left] = await sql<{ n: number }[]>`select count(*)::int as n from session where token = 'token-doomed'`
    expect(left!.n).toBe(1)
  })

  it('keeps row-level security on and forced on every organization table', async () => {
    const tables = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      select relname, relrowsecurity, relforcerowsecurity from pg_class
      where relkind = 'r' and relname in ${sql([...TENANT_TABLES])} order by relname`
    expect(tables).toHaveLength(TENANT_TABLES.length)
    expect(tables.every((table) => table.relrowsecurity && table.relforcerowsecurity)).toBe(true)
  })
})
