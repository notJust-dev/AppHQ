import { describe, expect, it } from 'vitest'
import { DARK_APP_COLORS, DARK_NO_APP_COLOR } from '@/lib/app-color'
import { HEADLINES, appsEarning, recapFixture } from '@/test/recap'
import {
  bannerMonth,
  cardAlt,
  cardUrl,
  changeLine,
  donutSlices,
  formatCardValue,
  funnelStages,
  offeredCards,
  pdfUrl,
  pickTiles,
  withoutAppNames,
} from './recap'
import { wholePercents } from './revenue-slices'

describe('the overview tiles', () => {
  it('takes the first four numbers with data, in the recap’s order', () => {
    expect(pickTiles(recapFixture()).map((tile) => tile.key)).toEqual(['mrr', 'revenue', 'downloads', 'socialViews'])
  })

  it('skips numbers nobody reported', () => {
    const recap = recapFixture({
      headlines: [
        HEADLINES.mrr(null),
        HEADLINES.revenue(null),
        HEADLINES.downloads(24_180),
        HEADLINES.socialViews(null),
        HEADLINES.activeSubs(null),
        HEADLINES.trials(0, 0),
        HEADLINES.newCustomers(null),
      ],
    })
    // A zero that was reported is data; a number nobody reported is not.
    expect(pickTiles(recap).map((tile) => tile.key)).toEqual(['downloads', 'trials'])
  })

  it('writes changes as the cards read them', () => {
    const [mrr, , , views] = pickTiles(recapFixture())
    expect(changeLine(mrr!, '2026-10')).toEqual({ text: '+6% vs Oct', tone: 'positive' })
    expect(changeLine(views!, '2026-10')).toEqual({ text: '−8% vs Oct', tone: 'negative' })
    expect(changeLine(views!, '2026-10', true)?.text).toBe('−8% vs October')
    expect(changeLine(HEADLINES.revenue(1_004, 1_000), '2026-10')).toEqual({ text: 'no change', tone: 'muted' })
    expect(changeLine(HEADLINES.revenue(1_000, 1_006), '2026-10')).toEqual({ text: '−1% vs Oct', tone: 'negative' })
    expect(changeLine(HEADLINES.downloads(120, 0), '2026-10')).toEqual({ text: 'new', tone: 'muted' })
    expect(changeLine(HEADLINES.revenue(1_000), '2026-10')).toBeNull()
  })

  it('keeps big numbers short enough for a tile', () => {
    expect(formatCardValue(24_180, 'count')).toBe('24,180')
    expect(formatCardValue(612_000, 'count')).toBe('612K')
    expect(formatCardValue(12_400_000, 'count')).toBe('12.4M')
    expect(formatCardValue(1_234_567, 'usd')).toBe('$1,234,567')
    expect(formatCardValue(47.2, 'usd')).toBe('$47.20')
  })
})

describe('which cards are offered', () => {
  it('offers all four when everything has numbers', () => {
    expect(offeredCards(recapFixture())).toEqual(['overview', 'apps', 'funnel', 'months'])
  })

  it('needs two earning apps for revenue by app', () => {
    expect(offeredCards(recapFixture({ appRevenue: appsEarning([['Lumen Notes', 900], ['Pebble Run', 0]]) }))).not.toContain('apps')
    expect(offeredCards(recapFixture({ appRevenue: appsEarning([['Lumen Notes', 900], ['Pebble Run', 1]]) }))).toContain('apps')
  })

  it('needs two funnel stages with numbers', () => {
    const funnel = { socialViews: null, downloads: 300, trials: null, trialsConverted: null, trialsRunning: null }
    expect(offeredCards(recapFixture({ funnel }))).not.toContain('funnel')
    expect(offeredCards(recapFixture({ funnel: { ...funnel, trials: 0 } }))).toContain('funnel')
  })

  it('needs three months for the months card', () => {
    const months = recapFixture().months
    expect(offeredCards(recapFixture({ months: months.slice(-2) }))).not.toContain('months')
    expect(offeredCards(recapFixture({ months: months.slice(-3) }))).toContain('months')
  })

  it('offers nothing without numbers', () => {
    const recap = recapFixture({
      headlines: recapFixture().headlines.map((entry) => ({ ...entry, value: null, compare: null, comparable: false })),
      appRevenue: [],
      funnel: { socialViews: null, downloads: null, trials: null, trialsConverted: null, trialsRunning: null },
      months: [],
    })
    expect(offeredCards(recap)).toEqual([])
  })
})

describe('the revenue donut', () => {
  it('has a slice per app up to five', () => {
    const slices = donutSlices(recapFixture())
    expect(slices.map((slice) => [slice.label, slice.revenue, Math.round(slice.share * 100)])).toEqual([
      ['Habitloop', 4460, 52],
      ['Trailmate', 2510, 29],
      ['Dishcraft', 1180, 14],
      ['Quillnote', 470, 5],
    ])
    const five = appsEarning([['A', 50], ['B', 40], ['C', 30], ['D', 20], ['E', 10]])
    expect(donutSlices(recapFixture({ appRevenue: five })).map((slice) => slice.label)).toEqual(['A', 'B', 'C', 'D', 'E'])
  })

  it('draws each app in its own colour', () => {
    const { purple, teal, red, yellow } = DARK_APP_COLORS
    expect(donutSlices(recapFixture()).map((slice) => slice.color)).toEqual([purple, teal, red, yellow])
  })

  it('adds up the rest as "Other" past five apps', () => {
    const six = appsEarning([['A', 50], ['B', 40], ['C', 30], ['D', 20], ['E', 10.25], ['F', 5.5], ['G', 0]])
    const slices = donutSlices(recapFixture({ appRevenue: six }))
    expect(slices.map((slice) => [slice.label, slice.revenue])).toEqual([
      ['A', 50],
      ['B', 40],
      ['C', 30],
      ['D', 20],
      ['Other', 15.75],
    ])
    expect(slices.at(-1)).toMatchObject({ other: true, color: DARK_NO_APP_COLOR, appId: null })
    expect(slices.reduce((sum, slice) => sum + slice.share, 0)).toBeCloseTo(1)
  })

  it('shows whole percents that add up to 100', () => {
    // Rounded one by one these would be 47, 36, 10 and 6: 99 in all.
    const apps = appsEarning([['A', 29_821], ['B', 22_769], ['C', 6_256], ['D', 4_075]])
    const percents = donutSlices(recapFixture({ appRevenue: apps })).map((slice) => slice.percent)
    expect(percents).toEqual([47, 36, 10, 7])
    expect(wholePercents([1 / 3, 1 / 3, 1 / 3])).toEqual([34, 33, 33])
    expect(wholePercents([0.999, 0.001])).toEqual([100, 0])
    expect(wholePercents([1])).toEqual([100])
  })
})

describe('the funnel', () => {
  it('gives each stage its rate from the one before', () => {
    expect(funnelStages(recapFixture()).map((stage) => [stage.label, stage.value, stage.rate])).toEqual([
      ['Social views', 612_000, null],
      ['Downloads', 24_180, '39.5 per 1,000 views'],
      ['Trials started', 2_140, '8.9% of downloads'],
      ['Trials converted', 790, '37% of trials'],
    ])
  })
})

describe('hiding the apps’ names', () => {
  it('numbers the apps from the one that earned the most, and keeps what they earned', () => {
    const hidden = withoutAppNames(recapFixture())
    expect(donutSlices(hidden).map((slice) => [slice.label, slice.revenue, slice.percent])).toEqual([
      ['App 1', 4460, 52],
      ['App 2', 2510, 29],
      ['App 3', 1180, 14],
      ['App 4', 470, 5],
    ])
    expect(cardAlt('apps', hidden)).toBe(
      'November 2026 revenue by app, a donut chart: App 1 $4,460 (52%), App 2 $2,510 (29%), App 3 $1,180 (14%), App 4 $470 (5%).',
    )
  })

  it('gives the apps colours by their place, not their own', () => {
    const { blue, brown, teal, yellow } = DARK_APP_COLORS
    expect(donutSlices(withoutAppNames(recapFixture())).map((slice) => slice.color)).toEqual([blue, brown, teal, yellow])
  })

  it('leaves the recap it was given, and every other number, as they were', () => {
    const recap = recapFixture()
    const hidden = withoutAppNames(recap)
    expect(recap.appRevenue[0]?.app.name).toBe('Habitloop')
    expect({ ...hidden, appRevenue: recap.appRevenue }).toEqual(recap)
  })
})

describe('the card and PDF addresses', () => {
  it('puts the PDF’s cards in their own order', () => {
    expect(pdfUrl(['months', 'overview', 'funnel'], '2026-11')).toBe('/recap/recap.pdf?month=2026-11&cards=overview,funnel,months')
  })

  it('asks for hidden names only where a card names apps', () => {
    expect(cardUrl('apps', '2026-11')).toBe('/recap/cards/apps.png?month=2026-11')
    expect(cardUrl('apps', '2026-11', true)).toBe('/recap/cards/apps.png?month=2026-11&names=hidden')
    // The other cards name no app, so their address, and their image, stay the same.
    expect(cardUrl('overview', '2026-11', true)).toBe('/recap/cards/overview.png?month=2026-11')
    expect(pdfUrl(['funnel', 'apps'], '2026-11', true)).toBe('/recap/recap.pdf?month=2026-11&cards=apps,funnel&names=hidden')
    expect(pdfUrl(['funnel', 'months'], '2026-11', true)).toBe('/recap/recap.pdf?month=2026-11&cards=funnel,months')
  })
})

describe('when the Overview announces the recap', () => {
  const on = (moment: string) => bannerMonth(new Date(moment))

  it('runs from a month’s last day through the 7th of the next', () => {
    expect(on('2026-11-29T23:59:59Z')).toBeNull()
    expect(on('2026-11-30T00:00:00Z')).toBe('2026-11')
    expect(on('2026-12-01T08:00:00Z')).toBe('2026-11')
    expect(on('2026-12-07T23:59:59Z')).toBe('2026-11')
    expect(on('2026-12-08T00:00:00Z')).toBeNull()
  })

  it('crosses the year, and February', () => {
    expect(on('2026-12-31T12:00:00Z')).toBe('2026-12')
    expect(on('2027-01-03T12:00:00Z')).toBe('2026-12')
    expect(on('2027-02-28T12:00:00Z')).toBe('2027-02')
    expect(on('2028-02-28T12:00:00Z')).toBeNull()
    expect(on('2028-02-29T12:00:00Z')).toBe('2028-02')
  })
})
