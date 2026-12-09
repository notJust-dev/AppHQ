import { addDays, type IsoDate } from '../lib/dates.js'

/**
 * Spotting a review attack: a burst of reviews nobody earned, usually five stars from accounts
 * made for it, sometimes ones bought to get the app taken down for manipulation, sometimes a pile
 * of one-star reviews. One app's last week is set against its own previous eight. No single sign
 * is enough, since a launch or a feature on the store brings a real burst too; two or more
 * together raise an alert.
 */

/** The days examined, up to and including the last one. */
export const WINDOW_DAYS = 7
/** The days before the window that say what is normal for the app. */
export const BASELINE_DAYS = 56

export interface DetectReview {
  id: string
  createdAt: Date
  rating: number
  title: string | null
  body: string | null
  /** App Store territory, or Google Play language: where the review comes from, as far as is known. */
  origin: string | null
}

export interface DetectInput {
  reviews: DetectReview[]
  /** Downloads per day, both stores together; days without a number are missing. */
  downloads: Map<IsoDate, number>
  /** New App Store ratings per day, with or without text, from the daily rating counts. */
  ratings: Map<IsoDate, number>
  /** The window's last day. */
  through: IsoDate
}

export type SignalKey = 'volume' | 'skew' | 'downloads' | 'origins' | 'duplicates' | 'short' | 'ratings'

export interface Signal {
  key: SignalKey
  /** One line for the person: what was seen, in numbers. */
  detail: string
}

export interface Detection {
  level: 'none' | 'watch' | 'likely'
  /** Which way the stars lean, when they lean hard. */
  direction: 'positive' | 'negative' | null
  window: { from: IsoDate; to: IsoDate }
  baseline: { from: IsoDate; to: IsoDate }
  signals: Signal[]
  /** The window's reviews that carry a sign themselves, most telling first. */
  flagged: string[]
  counts: { window: number; expected: number }
}

const day = (date: Date) => date.toISOString().slice(0, 10) as IsoDate
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits
const percent = (value: number) => `${Math.round(value * 100)}%`

/** Lowercase words, without punctuation, emoji or repeated spaces. */
export function normalizeText(review: Pick<DetectReview, 'title' | 'body'>): string {
  return `${review.title ?? ''} ${review.body ?? ''}`
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const words = (text: string) => new Set(text.split(' ').filter(Boolean))

function jaccard(a: Set<string>, b: Set<string>) {
  let shared = 0
  for (const word of a) if (b.has(word)) shared++
  const union = a.size + b.size - shared
  return union === 0 ? 0 : shared / union
}

/** A review that says almost nothing: "great app", "best ever", a lone word. */
export const isShort = (review: Pick<DetectReview, 'title' | 'body'>) => {
  const text = normalizeText({ title: null, body: review.body ?? review.title })
  return words(text).size <= 3 || text.length <= 20
}

/**
 * Groups of near-identical reviews: the same words after normalizing, or four fifths of their
 * words in common for reviews of at least four words. Returns the ids in groups of two or more.
 */
export function duplicateIds(reviews: Pick<DetectReview, 'id' | 'title' | 'body'>[]): Set<string> {
  const texts = reviews.map((review) => ({ id: review.id, text: normalizeText(review) })).filter((entry) => entry.text)
  const sets = texts.map((entry) => words(entry.text))
  const found = new Set<string>()
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i]!
      const b = texts[j]!
      const same = a.text === b.text || (sets[i]!.size >= 4 && sets[j]!.size >= 4 && jaccard(sets[i]!, sets[j]!) >= 0.8)
      if (same) {
        found.add(a.id)
        found.add(b.id)
      }
    }
  }
  return found
}

export function detectAttack(input: DetectInput): Detection {
  const window = { from: addDays(input.through, -(WINDOW_DAYS - 1)), to: input.through }
  const baseline = { from: addDays(window.from, -BASELINE_DAYS), to: addDays(window.from, -1) }
  const inWindow = input.reviews.filter((review) => day(review.createdAt) >= window.from && day(review.createdAt) <= window.to)
  const before = input.reviews.filter((review) => day(review.createdAt) >= baseline.from && day(review.createdAt) <= baseline.to)

  const perDay = before.length / BASELINE_DAYS
  const expected = perDay * WINDOW_DAYS
  const signals: Signal[] = []
  const flagged = new Map<string, number>()
  const flag = (id: string, weight: number) => flagged.set(id, (flagged.get(id) ?? 0) + weight)

  // More reviews than usual, over the week or on one day.
  const byDay = new Map<IsoDate, number>()
  for (const review of inWindow) byDay.set(day(review.createdAt), (byDay.get(day(review.createdAt)) ?? 0) + 1)
  const busiest = Math.max(0, ...byDay.values())
  const typicalDay = Math.max(perDay, 0.5)
  if (inWindow.length >= 10 && inWindow.length >= 3 * Math.max(expected, 1)) {
    signals.push({ key: 'volume', detail: `${inWindow.length} reviews in ${WINDOW_DAYS} days, against about ${round(expected)} usually.` })
  } else if (busiest >= 8 && busiest >= 5 * typicalDay) {
    signals.push({ key: 'volume', detail: `${busiest} reviews on one day, against about ${round(perDay)} a day usually.` })
  }

  // Stars piling up at one end.
  const share = (list: DetectReview[], stars: number) => (list.length === 0 ? 0 : list.filter((review) => review.rating === stars).length / list.length)
  let direction: Detection['direction'] = null
  for (const [stars, lean] of [
    [5, 'positive'],
    [1, 'negative'],
  ] as const) {
    const now = share(inWindow, stars)
    const usual = share(before, stars)
    const count = inWindow.filter((review) => review.rating === stars).length
    if (count >= 8 && now >= 0.85 && now - usual >= 0.2) {
      direction = lean
      signals.push({ key: 'skew', detail: `${percent(now)} of this week's reviews have ${stars} ${stars === 1 ? 'star' : 'stars'}, against ${percent(usual)} usually.` })
      for (const review of inWindow) if (review.rating === stars) flag(review.id, 1)
    }
  }

  // Reviews out of step with downloads: many reviews from few new users.
  const downloadsIn = (from: IsoDate, to: IsoDate) => {
    let total = 0
    let days = 0
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const value = input.downloads.get(date)
      if (value !== undefined) {
        total += value
        days++
      }
    }
    return { total, days }
  }
  const windowDownloads = downloadsIn(window.from, window.to)
  const baselineDownloads = downloadsIn(baseline.from, baseline.to)
  if (windowDownloads.days >= 3 && baselineDownloads.days >= 14 && baselineDownloads.total > 0) {
    // Only the window's days with downloads, so a store that reports late doesn't count as zero.
    const counted = inWindow.filter((review) => input.downloads.has(day(review.createdAt))).length
    const rateNow = counted / Math.max(windowDownloads.total, 1)
    const rateUsual = before.length / baselineDownloads.total
    if (counted >= 10 && rateNow >= 3 * Math.max(rateUsual, 0.0005)) {
      signals.push({
        key: 'downloads',
        detail: `${round(rateNow * 1000)} reviews per 1,000 downloads this week, against ${round(rateUsual * 1000)} usually.`,
      })
    }
  }

  // A surge from countries (or languages) the app rarely hears from.
  const origins = new Map<string, number>()
  for (const review of before) if (review.origin) origins.set(review.origin, (origins.get(review.origin) ?? 0) + 1)
  const fresh = new Map<string, DetectReview[]>()
  for (const review of inWindow) {
    if (!review.origin) continue
    const usual = origins.get(review.origin) ?? 0
    if (usual <= Math.max(1, before.length * 0.02)) fresh.set(review.origin, [...(fresh.get(review.origin) ?? []), review])
  }
  const surging = [...fresh].filter(([, list]) => list.length >= 3)
  const fromSurging = surging.reduce((sum, [, list]) => sum + list.length, 0)
  if (fromSurging >= 6 && fromSurging >= inWindow.length * 0.3) {
    signals.push({
      key: 'origins',
      detail: `${fromSurging} of this week's reviews come from where the app rarely gets any: ${surging
        .map(([origin, list]) => `${origin} (${list.length})`)
        .join(', ')}.`,
    })
    for (const [, list] of surging) for (const review of list) flag(review.id, 1)
  }

  // Near-identical wording.
  const duplicates = duplicateIds(inWindow)
  if (duplicates.size >= 4 && duplicates.size >= inWindow.length * 0.2) {
    signals.push({ key: 'duplicates', detail: `${duplicates.size} reviews this week repeat each other almost word for word.` })
    for (const id of duplicates) flag(id, 2)
  }

  // Reviews that say almost nothing.
  const shortShare = (list: DetectReview[]) => (list.length === 0 ? 0 : list.filter(isShort).length / list.length)
  const shortNow = inWindow.filter(isShort)
  if (shortNow.length >= 8 && shortShare(inWindow) >= 0.6 && shortShare(inWindow) >= 2 * shortShare(before)) {
    signals.push({ key: 'short', detail: `${percent(shortShare(inWindow))} of this week's reviews are a few words long, against ${percent(shortShare(before))} usually.` })
    for (const review of shortNow) flag(review.id, 1)
  }

  // App Store ratings without text, from the daily rating counts.
  const sum = (from: IsoDate, to: IsoDate) => {
    let total = 0
    let days = 0
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const value = input.ratings.get(date)
      if (value !== undefined) {
        total += value
        days++
      }
    }
    return { total, days }
  }
  const ratingsNow = sum(window.from, window.to)
  const ratingsBefore = sum(baseline.from, baseline.to)
  if (ratingsNow.days >= 2 && ratingsBefore.days >= 7) {
    const usualPerDay = ratingsBefore.total / ratingsBefore.days
    const nowPerDay = ratingsNow.total / ratingsNow.days
    if (ratingsNow.total >= 30 && nowPerDay >= 4 * Math.max(usualPerDay, 1)) {
      signals.push({ key: 'ratings', detail: `About ${Math.round(nowPerDay)} new App Store ratings a day this week, against ${round(usualPerDay)} usually.` })
    }
  }

  const level = signals.length >= 3 ? 'likely' : signals.length === 2 ? 'watch' : 'none'
  return {
    level,
    direction,
    window,
    baseline,
    signals,
    flagged: [...flagged].sort((a, b) => b[1] - a[1]).map(([id]) => id),
    counts: { window: inWindow.length, expected: round(expected) },
  }
}
