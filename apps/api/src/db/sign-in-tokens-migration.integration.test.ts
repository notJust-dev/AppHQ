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
 * Migration 0015 on a database in the shape before it: the provider tokens stored with Google
 * and GitHub sign-ins are blanked, and the rows, a password hash included, stay as they were.
 * Runs on its own throwaway database (made and dropped here), on the server TEST_DATABASE_URL
 * points at. Tokens are invented.
 */
const url = testDatabaseUrl()

describe.skipIf(!url)('migration 0015: no sign-in tokens', () => {
  const server = new URL(url ?? 'postgres://unused/x_test')
  const name = `sign_in_tokens_migration_${process.pid}_test`
  const admin = postgres(url ?? '', { max: 1, onnotice: () => {} })
  const target = new URL(server)
  target.pathname = `/${name}`
  const sql = postgres(target.toString(), { max: 1, onnotice: () => {} })
  const db = drizzle(sql)
  const before = mkdtempSync(join(tmpdir(), 'apphq-migrations-'))

  beforeAll(async () => {
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.unsafe(`create database "${name}"`)

    // The migrations as they were before this one: 0000 to 0014.
    const folder = fileURLToPath(new URL('../../drizzle', import.meta.url))
    cpSync(folder, before, { recursive: true })
    const journalPath = join(before, 'meta', '_journal.json')
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { idx: number; tag: string }[] }
    journal.entries = journal.entries.filter((entry) => entry.idx <= 14)
    expect(journal.entries.at(-1)?.tag).toBe('0014_access_lost')
    writeFileSync(journalPath, JSON.stringify(journal))
    await migrate(db, { migrationsFolder: before })

    const [person] = await sql<{ id: string }[]>`
      insert into "user" (name, email, email_verified) values ('Invented', 'tokens-migration@example.com', true) returning id`
    const later = '2027-01-01T00:00:00Z'
    await sql`insert into account (account_id, provider_id, user_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, updated_at) values
      ('google-sub-1', 'google', ${person!.id}, 'enc-access', 'enc-refresh', 'id-token', ${later}, ${later}, 'openid,email,profile', now()),
      ('github-id-1', 'github', ${person!.id}, 'enc-access-2', null, null, null, null, 'user:email', now())`
    await sql`insert into account (account_id, provider_id, user_id, password, updated_at) values
      (${person!.id}, 'credential', ${person!.id}, 'invented-hash', now())`

    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) })
  })

  afterAll(async () => {
    await sql.end()
    await admin.unsafe(`drop database if exists "${name}"`)
    await admin.end()
    rmSync(before, { recursive: true, force: true })
  })

  it('blanks every token and its expiry, and keeps the rows that link a person to a sign-in', async () => {
    const rows = await sql<Record<string, unknown>[]>`
      select provider_id, account_id, access_token, refresh_token, id_token, access_token_expires_at, refresh_token_expires_at, scope, password
      from account order by provider_id`
    expect(rows).toEqual([
      { provider_id: 'credential', account_id: expect.any(String), access_token: null, refresh_token: null, id_token: null, access_token_expires_at: null, refresh_token_expires_at: null, scope: null, password: 'invented-hash' },
      { provider_id: 'github', account_id: 'github-id-1', access_token: null, refresh_token: null, id_token: null, access_token_expires_at: null, refresh_token_expires_at: null, scope: 'user:email', password: null },
      { provider_id: 'google', account_id: 'google-sub-1', access_token: null, refresh_token: null, id_token: null, access_token_expires_at: null, refresh_token_expires_at: null, scope: 'openid,email,profile', password: null },
    ])
  })
})
