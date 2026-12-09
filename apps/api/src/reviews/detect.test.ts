import { describe, expect, it } from 'vitest'
import { addDays } from '../lib/dates.js'
import { detectAttack, duplicateIds, isShort, normalizeText, type DetectReview } from './detect.js'

const THROUGH = '2026-11-30'
let next = 0

/** A review `daysAgo` days before the window's last day. */
const review = (daysAgo: number, overrides: Partial<DetectReview> = {}): DetectReview => ({
  id: `review-${next++}`,
  createdAt: new Date(`${addDays(THROUGH, -daysAgo)}T12:00:00Z`),
  rating: 4,
  title: 'Useful',
  body: `Helps me plan my week, number ${next}, though the widget could show more days.`,
  origin: 'USA',
  ...overrides,
})

/** A normal app: about one varied review every two days for the eight weeks before the window. */
const ordinary = () =>
  Array.from({ length: 28 }, (_, index) =>
    review(7 + index * 2, { rating: [5, 4, 5, 3, 5, 2, 4][index % 7], origin: ['USA', 'GBR', 'DEU'][index % 3] }),
  )

const downloads = (perDay: number) => {
  const map = new Map<string, number>()
  for (let i = 0; i < 63; i++) map.set(addDays(THROUGH, -i), perDay)
  return map
}

describe('review attack detection', () => {
  it('stays quiet for an ordinary week', () => {
    const reviews = [...ordinary(), review(1), review(3, { rating: 5 }), review(5, { rating: 2 })]
    const result = detectAttack({ reviews, downloads: downloads(100), ratings: new Map(), through: THROUGH })
    expect(result.level).toBe('none')
    expect(result.signals).toEqual([])
  })

  it('stays at one sign for a real burst of varied reviews, such as a launch', () => {
    // Twenty people writing their own words: few words in common between any two.
    const vocabulary = 'calendar sync tablet rotate onboarding theme reminders morning widgets weekly price free trial export backup offline maps hiking trail battery fast slow login password support email crash freeze update version design colors fonts layout notes habits streak goals chart graph share friends family privacy ads subscription refund value daily routine focus timer sleep water steps gym meals recipes shopping list budget bills travel packing language lessons music playlist podcast reading books'.split(' ')
    const burst = Array.from({ length: 20 }, (_, index) =>
      review(index % 3, { rating: [5, 4, 3, 5, 2][index % 5], body: vocabulary.slice(index * 3, index * 3 + 5).join(' ') }),
    )
    // A launch brings downloads with the reviews.
    const launch = downloads(100)
    for (let i = 0; i < 7; i++) launch.set(addDays(THROUGH, -i), 1000)
    const result = detectAttack({ reviews: [...ordinary(), ...burst], downloads: launch, ratings: new Map(), through: THROUGH })
    expect(result.signals.map((signal) => signal.key)).toEqual(['volume'])
    expect(result.level).toBe('none')
  })

  it('raises a likely alert for a flood of short five-star reviews from new countries', () => {
    const flood = Array.from({ length: 24 }, (_, index) =>
      review(index % 2, { rating: 5, title: null, body: index % 2 ? 'Great app' : 'Best app ever', origin: index % 2 ? 'VNM' : 'IDN' }),
    )
    const result = detectAttack({ reviews: [...ordinary(), ...flood], downloads: downloads(100), ratings: new Map(), through: THROUGH })
    const keys = result.signals.map((signal) => signal.key)
    expect(keys).toEqual(expect.arrayContaining(['volume', 'skew', 'origins', 'duplicates', 'short']))
    expect(result.level).toBe('likely')
    expect(result.direction).toBe('positive')
    expect(result.flagged).toHaveLength(24)
    expect(result.flagged).toEqual(expect.arrayContaining(flood.map((entry) => entry.id)))
  })

  it('names a one-star pile-up as negative', () => {
    const pile = Array.from({ length: 15 }, (_, index) => review(index % 3, { rating: 1, body: 'Terrible scam app do not download', origin: 'USA' }))
    const result = detectAttack({ reviews: [...ordinary(), ...pile], downloads: downloads(100), ratings: new Map(), through: THROUGH })
    expect(result.direction).toBe('negative')
    expect(result.level).not.toBe('none')
  })

  it('compares reviews with downloads only over days that have downloads', () => {
    const flood = Array.from({ length: 25 }, (_, index) => review(index % 5, { body: `Words that differ for review ${index}, nothing alike at all here.` }))
    const late = downloads(100)
    // The last two days have no downloads yet, as when a store reports late.
    late.delete(THROUGH)
    late.delete(addDays(THROUGH, -1))
    const result = detectAttack({ reviews: [...ordinary(), ...flood], downloads: late, ratings: new Map(), through: THROUGH })
    expect(result.signals.map((signal) => signal.key)).toContain('downloads')
  })

  it('reads a jump in App Store ratings without text', () => {
    const ratings = new Map<string, number>()
    for (let i = 7; i < 63; i++) ratings.set(addDays(THROUGH, -i), 3)
    for (let i = 0; i < 7; i++) ratings.set(addDays(THROUGH, -i), 40)
    const result = detectAttack({ reviews: ordinary(), downloads: new Map(), ratings, through: THROUGH })
    expect(result.signals.map((signal) => signal.key)).toEqual(['ratings'])
  })
})

describe('review text helpers', () => {
  it('normalizes case, punctuation and emoji away', () => {
    expect(normalizeText({ title: 'GREAT!!', body: 'Love it 😍  so much.' })).toBe('great love it so much')
  })

  it('finds near-identical reviews but not merely similar ones', () => {
    const found = duplicateIds([
      { id: 'a', title: null, body: 'This app changed my life, best purchase this year' },
      { id: 'b', title: null, body: 'This app changed my life! Best purchase this year!!' },
      { id: 'c', title: null, body: 'This app is fine but the sync between my phone and tablet breaks' },
    ])
    expect([...found].sort()).toEqual(['a', 'b'])
  })

  it('tells short reviews from real ones', () => {
    expect(isShort({ title: null, body: 'Great app' })).toBe(true)
    expect(isShort({ title: 'Nice', body: null })).toBe(true)
    expect(isShort({ title: null, body: 'Works well offline and the maps load quickly on old phones' })).toBe(false)
  })
})
