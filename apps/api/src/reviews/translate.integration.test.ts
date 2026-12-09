import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDb } from '../db/client.js'
import { runMigrations } from '../db/migrate.js'
import { apps, member, reviews, user } from '../db/schema.js'
import { listReviews } from '../queries/reviews.js'
import { testDatabaseUrl } from '../test/database.js'
import { removeTestOrganization, testOrganization } from '../test/organizations.js'
import type { Scope } from '../organizations/scope.js'
import { translateReviews, type ReviewAiConfig, type ReviewText } from './ai.js'
import { saveReviews, type ReviewReading } from './save.js'
import { languagesIn } from '../organizations/language.js'
import { countPending, resetTranslationRuns, translatePending, translateWaiting } from './translate.js'

// Claude is never called: a stand-in says German for text with "Hallo" and translates it.
vi.mock('./ai.js', async (original) => ({
  ...(await original<typeof import('./ai.js')>()),
  translateReviews: vi.fn(async (_config: ReviewAiConfig, _target: string, items: ReviewText[]) =>
    items.map((item) => {
      const german = `${item.title} ${item.body}`.includes('Hallo')
      return {
        id: item.id,
        sourceLanguage: german ? 'de' : 'en',
        title: german && item.title ? `EN ${item.title}` : null,
        body: german && item.body ? `EN ${item.body}` : null,
      }
    }),
  ),
}))

const config: ReviewAiConfig = { apiKey: 'test-key-not-a-real-one', model: 'test-model', translationModel: 'test-model' }
const quiet = { info: () => {}, warn: () => {} }

// Runs only when a database is provided: TEST_DATABASE_URL=postgres://.../appdashboard_test
const url = testDatabaseUrl()

describe.skipIf(!url)('Translating reviews, against a real database', () => {
  const { db, sql } = createDb(url ?? 'postgres://unused')
  const run = randomUUID().slice(0, 8)
  const appId = randomUUID()
  const now = new Date()
  let scope: Scope
  let userId: string

  const reading = (id: string, overrides: Partial<ReviewReading> = {}): ReviewReading => ({
    appId,
    store: 'app_store',
    externalId: `${id}-${run}`,
    rating: 4,
    title: `Title ${id}`,
    body: `Body ${id}`,
    createdAt: now,
    ...overrides,
  })

  const byId = async () => {
    const rows = await db
      .select()
      .from(reviews)
      .where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.appId, appId)))
    return Object.fromEntries(rows.map((row) => [row.externalId.split('-')[0], row]))
  }

  beforeAll(async () => {
    await runMigrations({ db, sql })
    scope = await testOrganization(db, `translate-${run}`)
    await db.insert(apps).values({ organizationId: scope.organizationId, id: appId, name: 'Translated App' })
    await saveReviews(scope, [
      reading('english'),
      reading('german', { title: 'Hallo', body: 'Hallo Welt' }),
      reading('playEnglish', { store: 'google_play', language: 'en-US' }),
      reading('playGerman', { store: 'google_play', language: 'de', title: null, body: 'Hallo, gut' }),
      reading('stars', { title: null, body: null }),
    ])
    const [row] = await db
      .insert(user)
      .values({ name: 'Test Reader', email: `reader-${run}@example.com`, language: 'de' })
      .returning({ id: user.id })
    userId = row!.id
    await db.insert(member).values({ organizationId: scope.organizationId, userId, role: 'member' })
  })

  beforeEach(() => {
    resetTranslationRuns()
    vi.mocked(translateReviews).mockClear()
  })

  afterAll(async () => {
    await removeTestOrganization(db, scope)
    await db.delete(user).where(eq(user.id, userId))
    await sql.end({ timeout: 5 })
  })

  it('counts every review with words that is not known to be in the language', async () => {
    expect(await countPending(scope, 'en')).toBe(4)
  })

  it('translates what is in another language, and asks nothing about Play reviews in it', async () => {
    expect(await translatePending(scope, config, { language: 'en', now })).toBe(3)
    const asked = vi.mocked(translateReviews).mock.calls.flatMap(([, , items]) => items.map((item) => item.title))
    expect(asked).not.toContain('Title playEnglish')

    const saved = await byId()
    expect(saved.english).toMatchObject({ sourceLanguage: 'en', translations: {} })
    expect(saved.playEnglish).toMatchObject({ sourceLanguage: 'en-US', translations: {} })
    expect(saved.german?.sourceLanguage).toBe('de')
    expect(saved.german?.translations.en).toMatchObject({ title: 'EN Hallo', body: 'EN Hallo Welt' })
    // No title to translate stays no title.
    expect(saved.playGerman?.translations.en).toMatchObject({ title: null, body: 'EN Hallo, gut' })
    expect(await countPending(scope, 'en')).toBe(0)
  })

  it('lists each review with its translation into the language asked for', async () => {
    const { reviews: page } = await listReviews.handler(scope, { appId, limit: 10, language: 'en' })
    const german = page.find((review) => review.title === 'Hallo')
    const english = page.find((review) => review.title === 'Title english')
    expect(german).toMatchObject({ translatedTitle: 'EN Hallo', translatedBody: 'EN Hallo Welt', translatedTo: 'en', sourceLanguage: 'de' })
    expect(english).toMatchObject({ translatedTitle: null, translatedBody: null, translatedTo: null })
  })

  it('keeps one translation per language, and needs no detection again for another', async () => {
    // For German readers, only the reviews written in English still wait.
    expect(await countPending(scope, 'de')).toBe(2)
  })

  it('forgets the translations of a review whose text changed', async () => {
    await saveReviews(scope, [reading('german', { title: 'Hallo', body: 'Hallo, jetzt anders' })])
    expect((await byId()).german).toMatchObject({ sourceLanguage: null, translations: {} })
    expect(await countPending(scope, 'en')).toBe(1)
  })

  it('translates into the organization’s language and every member’s pick', async () => {
    expect((await languagesIn(db, scope.organizationId)).sort()).toEqual(['de', 'en'])
  })

  it('starts nothing in the background without a key, or with nothing waiting', async () => {
    expect(await translateWaiting(scope, 'en', quiet, null)).toBe(false)
    await translatePending(scope, config, { language: 'en', now })
    expect(await translateWaiting(scope, 'en', quiet, config)).toBe(false)
    expect(translateReviews).toHaveBeenCalledTimes(1)
  })
})
