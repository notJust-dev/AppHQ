import { describe, expect, it } from 'vitest'
import { revenueSlices, shareLabel } from './revenue-slices'

const apps = (entries: [string, number | null][]) =>
  entries.map(([name, revenue]) => ({ app: { id: `demo-${name}`, name }, revenue }))

describe('revenue split by app', () => {
  it('puts the app that earned the most first, whatever order they come in', () => {
    const slices = revenueSlices(apps([['Pebble Run', 25], ['Lumen Notes', 75]]))
    expect(slices.map((slice) => [slice.label, slice.revenue, slice.percent, slice.appId])).toEqual([
      ['Lumen Notes', 75, 75, 'demo-Lumen Notes'],
      ['Pebble Run', 25, 25, 'demo-Pebble Run'],
    ])
  })

  it('leaves out apps without revenue, and those that refunded more than they earned', () => {
    const slices = revenueSlices(apps([['A', null], ['B', 0], ['C', -12], ['D', 40]]))
    expect(slices.map((slice) => [slice.label, slice.percent])).toEqual([['D', 100]])
    expect(revenueSlices(apps([['A', null], ['B', 0]]))).toEqual([])
  })

  it('adds up the smallest as "Other" past five apps', () => {
    const slices = revenueSlices(apps([['F', 5], ['A', 50], ['B', 40], ['E', 10], ['C', 30], ['D', 20]]))
    expect(slices.map((slice) => [slice.label, slice.revenue])).toEqual([['A', 50], ['B', 40], ['C', 30], ['D', 20], ['Other', 15]])
    expect(slices.at(-1)).toMatchObject({ other: true, appId: null })
  })

  it('writes a sliver as less than one percent', () => {
    expect(revenueSlices(apps([['A', 9_990], ['B', 1]])).map(shareLabel)).toEqual(['100%', '<1%'])
  })
})
