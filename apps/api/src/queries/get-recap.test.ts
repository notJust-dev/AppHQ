import { describe, expect, it } from 'vitest'
import { comparedDays } from './get-recap.js'

describe('comparing a month like for like', () => {
  it('compares two whole months once the month is complete', () => {
    expect(comparedDays('2026-11', '2026-11-30')).toEqual({
      current: { from: '2026-11-01', to: '2026-11-30' },
      previous: { from: '2026-10-01', to: '2026-10-31' },
    })
    expect(comparedDays('2026-03', '2026-03-31')).toEqual({
      current: { from: '2026-03-01', to: '2026-03-31' },
      previous: { from: '2026-02-01', to: '2026-02-28' },
    })
  })

  it('compares the same first days of both months while the month is incomplete', () => {
    expect(comparedDays('2026-11', '2026-11-26')).toEqual({
      current: { from: '2026-11-01', to: '2026-11-26' },
      previous: { from: '2026-10-01', to: '2026-10-26' },
    })
  })

  it('cuts the days to the previous month\'s length', () => {
    expect(comparedDays('2026-03', '2026-03-30').previous).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(comparedDays('2028-03', '2028-03-30').previous).toEqual({ from: '2028-02-01', to: '2028-02-29' })
    expect(comparedDays('2026-05', '2026-05-30').previous).toEqual({ from: '2026-04-01', to: '2026-04-30' })
  })

  it('compares January with December of the year before', () => {
    expect(comparedDays('2027-01', '2027-01-10')).toEqual({
      current: { from: '2027-01-01', to: '2027-01-10' },
      previous: { from: '2026-12-01', to: '2026-12-10' },
    })
  })
})
