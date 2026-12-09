import { and, eq, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { Db } from '../db/client.js'
import { reviews, reviewSettings } from '../db/schema.js'
import { languagesIn } from '../organizations/language.js'
import type { Scope } from '../organizations/scope.js'
import { reviewAiConfig, translateReviews, type ReviewAiConfig } from './ai.js'

/**
 * Reviews in each person's language (see organizations/language.ts). Every review not written in
 * a language the organization's people use is translated into it, in the background: after each
 * sync, and whenever someone opens the inbox with reviews still waiting. Each review is
 * translated once per language, and kept.
 */

/** Reviews per request to Claude: enough to save round trips, few enough to answer quickly. */
const BATCH = 20

/** Most reviews one run translates; the next run picks up the rest. */
const PER_RUN = 400

/** Most runs in a row, so a backlog that never shrinks can't keep calling Claude. */
const MAX_RUNS = 25

/** After a failed run, how long until the inbox may start another for that language. */
const RETRY_AFTER_MS = 2 * 60_000

export interface ReviewSettingsValue {
  replyInstructions: string | null
}

export const DEFAULT_REVIEW_SETTINGS: ReviewSettingsValue = { replyInstructions: null }

/** The organization's review settings, or the defaults before anything was saved. */
export async function getReviewSettings(scope: Scope): Promise<ReviewSettingsValue> {
  const [row] = await scope.run((db) =>
    db.select().from(reviewSettings).where(eq(reviewSettings.organizationId, scope.organizationId)).limit(1),
  )
  return row ? { replyInstructions: row.replyInstructions } : DEFAULT_REVIEW_SETTINGS
}

export async function saveReviewSettings(scope: Scope, value: ReviewSettingsValue): Promise<void> {
  const set = { ...value, updatedAt: new Date() }
  await scope.run((db) =>
    db
      .insert(reviewSettings)
      .values({ organizationId: scope.organizationId, ...set })
      .onConflictDoUpdate({ target: reviewSettings.organizationId, set }),
  )
}

/** The primary language of a tag: `pt-BR` is `pt`. */
export const primaryLanguage = (tag: string) => tag.toLowerCase().split(/[-_]/)[0] ?? tag.toLowerCase()

const primaryOf = (column: SQL | typeof reviews.sourceLanguage | typeof reviews.language) => sql`split_part(lower(${column}), '-', 1)`

/**
 * Reviews that still need something for `language`: their language isn't known yet, or it is
 * another one and there is no translation into `language`. Reviews with no words never do.
 */
function needsTranslation(organizationId: string, language: string): SQL {
  return and(
    eq(reviews.organizationId, organizationId),
    or(isNotNull(reviews.title), isNotNull(reviews.body)),
    or(
      isNull(reviews.sourceLanguage),
      and(sql`${primaryOf(reviews.sourceLanguage)} <> ${primaryLanguage(language)}`, sql`not (${reviews.translations} ? ${language})`),
    ),
  )!
}

/** How many reviews wait to be translated into `language`. */
export async function countPending(scope: Scope, language: string): Promise<number> {
  const [row] = await scope.run((db) =>
    db.select({ count: sql<number>`count(*)::int` }).from(reviews).where(needsTranslation(scope.organizationId, language)),
  )
  return row?.count ?? 0
}

/**
 * Translates up to `limit` waiting reviews into `language`, newest first. A Google Play review
 * whose reported language is `language` is taken as written in it without asking Claude; the App
 * Store doesn't say, so those are always asked about. Returns how many were checked.
 */
export async function translatePending(
  scope: Scope,
  config: ReviewAiConfig,
  options: { language: string; limit?: number; now?: Date },
): Promise<number> {
  const { language } = options
  const now = options.now ?? new Date()
  const target = primaryLanguage(language)
  const waiting = needsTranslation(scope.organizationId, language)

  await scope.run((db) =>
    db
      .update(reviews)
      .set({ sourceLanguage: sql`${reviews.language}` })
      .where(and(waiting, isNull(reviews.sourceLanguage), isNotNull(reviews.language), sql`${primaryOf(reviews.language)} = ${target}`)),
  )

  const pending = await scope.run((db) =>
    db
      .select({ id: reviews.id, rating: reviews.rating, title: reviews.title, body: reviews.body })
      .from(reviews)
      .where(waiting)
      .orderBy(sql`${reviews.createdAt} desc`)
      .limit(options.limit ?? PER_RUN),
  )

  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH)
    // Claude is asked outside any unit of work; what it returns is saved in one of its own.
    const translations = await translateReviews(config, language, batch)
    await scope.run(async (db) => {
      for (const translation of translations) {
        const original = batch.find((review) => review.id === translation.id)
        if (!original) continue
        const written = primaryLanguage(translation.sourceLanguage) === target
        const entry = {
          title: original.title ? translation.title : null,
          body: original.body ? translation.body : null,
          at: now.toISOString(),
        }
        await db
          .update(reviews)
          .set({
            sourceLanguage: translation.sourceLanguage,
            // A review written in the language keeps no copy of its own words.
            ...(written ? {} : { translations: sql`${reviews.translations} || jsonb_build_object(${language}::text, ${JSON.stringify(entry)}::jsonb)` }),
          })
          .where(and(eq(reviews.organizationId, scope.organizationId), eq(reviews.id, translation.id)))
      }
    })
  }
  return pending.length
}

type Log = { info(message: string): void; warn(message: string): void }

/** Background runs, one per organization and language at a time, in this process. */
const running = new Map<string, Promise<void>>()
const failedAt = new Map<string, number>()

/**
 * Translates every waiting review into `language`, run after run, unless a run for it is already
 * going (then that one is joined). A failure is logged, never thrown.
 */
function translateAll(scope: Scope, config: ReviewAiConfig, language: string, log: Log): Promise<void> {
  const key = `${scope.organizationId}:${language}`
  const current = running.get(key)
  if (current) return current
  const work = (async () => {
    try {
      let checked = 0
      for (let run = 0; run < MAX_RUNS; run++) {
        const done = await translatePending(scope, config, { language })
        checked += done
        if (done < PER_RUN) break
      }
      failedAt.delete(key)
      if (checked > 0) log.info(`reviews: ${checked} checked for translation into ${language}`)
    } catch (err) {
      failedAt.set(key, Date.now())
      log.warn(`reviews: translation into ${language} failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      running.delete(key)
    }
  })()
  running.set(key, work)
  return work
}

/**
 * For the inbox: starts translating the reviews still waiting for the person's language, unless
 * a run is going or one failed moments ago. Says whether translations are on their way, so the
 * inbox can look again shortly.
 */
export async function translateWaiting(
  scope: Scope,
  language: string,
  log: Log,
  config: ReviewAiConfig | null = reviewAiConfig(),
): Promise<boolean> {
  if (!config) return false
  const key = `${scope.organizationId}:${language}`
  if (running.has(key)) return true
  if (Date.now() - (failedAt.get(key) ?? 0) < RETRY_AFTER_MS) return false
  if ((await countPending(scope, language)) === 0) return false
  void translateAll(scope, config, language, log)
  return true
}

/**
 * After a sync that read reviews: translates the new ones into every language the organization's
 * people use, when the API has a key. Never fails the sync.
 */
export async function translateAfterSync(
  db: Db,
  scope: Scope,
  log: Log,
  config: ReviewAiConfig | null = reviewAiConfig(),
): Promise<void> {
  if (!config) return
  try {
    for (const language of await languagesIn(db, scope.organizationId)) await translateAll(scope, config, language, log)
  } catch (err) {
    log.warn(`reviews: translation failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** For tests: forgets the runs of this process. */
export function resetTranslationRuns(): void {
  running.clear()
  failedAt.clear()
}
