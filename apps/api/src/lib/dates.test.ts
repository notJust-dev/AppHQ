import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  daysInMonth,
  eachDay,
  monthOf,
  monthRange,
  previousPeriod,
  rangeLength,
  recapMonthFor,
  trailingRange,
} from './dates.js'

describe('dates', () => {
  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('counts both ends of a range', () => {
    expect(rangeLength({ from: '2026-11-01', to: '2026-11-01' })).toBe(1)
    expect(rangeLength({ from: '2026-11-01', to: '2026-11-28' })).toBe(28)
    expect(eachDay({ from: '2026-11-29', to: '2026-12-01' })).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
    ])
  })

  it('gives the adjacent period of equal length', () => {
    expect(previousPeriod({ from: '2026-11-08', to: '2026-11-14' })).toEqual({
      from: '2026-11-01',
      to: '2026-11-07',
    })
  })

  it('builds a trailing window that ends today in UTC', () => {
    const now = new Date('2026-11-20T23:30:00Z')
    expect(trailingRange(7, now)).toEqual({ from: '2026-11-14', to: '2026-11-20' })
  })

  it('steps months across the year boundary', () => {
    expect(monthOf('2026-12-31')).toBe('2026-12')
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2027-01', -1)).toBe('2026-12')
    expect(addMonths('2026-11', -11)).toBe('2025-12')
    expect(addMonths('2026-03', -14)).toBe('2025-01')
  })

  it('knows each month\'s length, leap years included', () => {
    expect(daysInMonth('2026-02')).toBe(28)
    expect(daysInMonth('2028-02')).toBe(29)
    expect(daysInMonth('2100-02')).toBe(28)
    expect(daysInMonth('2026-04')).toBe(30)
    expect(daysInMonth('2026-12')).toBe(31)
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
    expect(monthRange('2026-01')).toEqual({ from: '2026-01-01', to: '2026-01-31' })
  })

  it('makes a month the recap on its last day, and keeps the month before until then', () => {
    expect(recapMonthFor(new Date('2026-11-29T23:59:59Z'))).toBe('2026-10')
    expect(recapMonthFor(new Date('2026-11-30T00:00:00Z'))).toBe('2026-11')
    expect(recapMonthFor(new Date('2026-11-30T23:59:59Z'))).toBe('2026-11')
    expect(recapMonthFor(new Date('2026-12-01T00:00:00Z'))).toBe('2026-11')
    expect(recapMonthFor(new Date('2026-12-30T12:00:00Z'))).toBe('2026-11')
    expect(recapMonthFor(new Date('2026-12-31T12:00:00Z'))).toBe('2026-12')
    expect(recapMonthFor(new Date('2027-01-01T00:00:00Z'))).toBe('2026-12')
    expect(recapMonthFor(new Date('2026-02-28T12:00:00Z'))).toBe('2026-02')
    expect(recapMonthFor(new Date('2028-02-28T12:00:00Z'))).toBe('2028-01')
    expect(recapMonthFor(new Date('2028-02-29T12:00:00Z'))).toBe('2028-02')
  })

  it('reads the day in UTC, not local time', () => {
    // Late on the 29th in New York is already the 30th in UTC.
    expect(recapMonthFor(new Date('2026-11-29T23:30:00-05:00'))).toBe('2026-11')
  })
})
