import { describe, expect, it } from 'vitest'
import {
  allowedGroupings,
  coverage,
  defaultGrouping,
  formatPeriod,
  formatTick,
  groupRatio,
  groupValues,
  periodsOf,
  resolveGrouping,
} from './grouping'

/** Every day from `from` to `to`, both included. */
function daysFrom(from: string, to: string): string[] {
  const days: string[] = []
  for (let day = new Date(`${from}T00:00:00Z`); day.toISOString().slice(0, 10) <= to; day = new Date(day.getTime() + 86_400_000)) {
    days.push(day.toISOString().slice(0, 10))
  }
  return days
}

describe('which groupings a range offers', () => {
  it('fits the length of the range', () => {
    expect(allowedGroupings(7)).toEqual(['day'])
    expect(allowedGroupings(28)).toEqual(['day', 'week'])
    expect(allowedGroupings(90)).toEqual(['day', 'week', 'month'])
    expect(allowedGroupings(365)).toEqual(['week', 'month', 'quarter'])
  })

  it('defaults to days up to a month, weeks up to a quarter, then months', () => {
    expect(defaultGrouping(28)).toBe('day')
    expect(defaultGrouping(31)).toBe('day')
    expect(defaultGrouping(90)).toBe('week')
    expect(defaultGrouping(365)).toBe('month')
  })

  it('keeps a choice only while it suits the range', () => {
    expect(resolveGrouping('week', 28)).toBe('week')
    expect(resolveGrouping('quarter', 28)).toBe('day')
    expect(resolveGrouping('day', 365)).toBe('month')
    expect(resolveGrouping(undefined, 90)).toBe('week')
  })
})

describe('periods', () => {
  // Wednesday Oct 1 to Sunday Oct 19, 2026.
  const days = daysFrom('2026-10-01', '2026-10-19')

  it('run Monday to Sunday for weeks, cut at the ends of the range', () => {
    expect(periodsOf(days, 'week').map(({ from, to, days, calendarDays }) => ({ from, to, days, calendarDays }))).toEqual([
      { from: '2026-10-01', to: '2026-10-04', days: 4, calendarDays: 7 },
      { from: '2026-10-05', to: '2026-10-11', days: 7, calendarDays: 7 },
      { from: '2026-10-12', to: '2026-10-18', days: 7, calendarDays: 7 },
      { from: '2026-10-19', to: '2026-10-19', days: 1, calendarDays: 7 },
    ])
  })

  it('follow the calendar for months and quarters', () => {
    const year = daysFrom('2025-12-15', '2026-12-14')
    const months = periodsOf(year, 'month')
    expect(months).toHaveLength(13)
    expect(months[0]).toMatchObject({ from: '2025-12-15', to: '2025-12-31', days: 17, calendarDays: 31 })
    expect(months[2]).toMatchObject({ from: '2026-02-01', to: '2026-02-28', days: 28, calendarDays: 28 })
    const quarters = periodsOf(year, 'quarter')
    expect(quarters.map((quarter) => [quarter.from, quarter.to])).toEqual([
      ['2025-12-15', '2025-12-31'],
      ['2026-01-01', '2026-03-31'],
      ['2026-04-01', '2026-06-30'],
      ['2026-07-01', '2026-09-30'],
      ['2026-10-01', '2026-12-14'],
    ])
    expect(quarters[1]).toMatchObject({ first: 17, last: 106, days: 90, calendarDays: 90 })
  })

  it('are the days themselves when grouped by day', () => {
    const periods = periodsOf(days, 'day')
    expect(periods).toHaveLength(days.length)
    expect(periods[3]).toMatchObject({ from: '2026-10-04', first: 3, last: 3, days: 1, calendarDays: 1 })
  })
})

describe('grouped values', () => {
  const days = daysFrom('2026-10-01', '2026-10-12') // Thu..Sun, Mon..Sun, Mon
  const periods = periodsOf(days, 'week')

  it('add up flows and keep the latest level, skipping days without a value', () => {
    const values = [1, 2, null, 4, 10, 10, 10, 10, 10, 10, null, 5]
    expect(groupValues(periods, values)).toEqual([7, 60, 5])
    expect(groupValues(periods, values, 'last')).toEqual([4, 10, 5])
    expect(groupValues(periods, days.map(() => null))).toEqual([null, null, null])
  })

  it('work rates out from the totals, over the days that have both sides', () => {
    const clicks = [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 50]
    const impressions = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, null]
    expect(groupRatio(periods, clicks, impressions)).toEqual([0.1, 0, null])
  })
})

describe('period names', () => {
  const days = daysFrom('2026-09-28', '2026-10-06')
  const [first, second] = periodsOf(days, 'week')

  it('say which days a period covers', () => {
    expect(formatPeriod(first!, 'week')).toBe('Sep 28 – Oct 4')
    expect(formatPeriod(second!, 'week')).toBe('Oct 5 – 6')
    expect(coverage(first!)).toBe('')
    expect(coverage(second!)).toBe('2 of 7 days')
    const [month] = periodsOf(daysFrom('2026-10-01', '2026-10-31'), 'month')
    expect(formatPeriod(month!, 'month')).toBe('October 2026')
    const [quarter] = periodsOf(daysFrom('2026-10-01', '2026-10-31'), 'quarter')
    expect(formatPeriod(quarter!, 'quarter')).toBe('Q4 2026')
  })

  it('give months their year on the axis only when the range reaches into another year', () => {
    const thisYear = periodsOf(daysFrom('2026-03-01', '2026-06-30'), 'month')
    expect(formatTick(thisYear[0]!, 'month', thisYear)).toBe('Mar')
    const twoYears = periodsOf(daysFrom('2025-12-01', '2026-02-28'), 'month')
    expect(formatTick(twoYears[0]!, 'month', twoYears)).toBe('Dec 2025')
  })
})
