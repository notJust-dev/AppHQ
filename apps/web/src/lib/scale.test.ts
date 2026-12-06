import { describe, expect, it } from 'vitest'
import { rangeScale } from './scale'

describe('rangeScale', () => {
  it('fits the axis to the values instead of starting at 0', () => {
    const scale = rangeScale(8000, 8200)
    expect(scale.min).toBeGreaterThan(7000)
    expect(scale.min).toBeLessThanOrEqual(8000)
    expect(scale.max).toBeGreaterThanOrEqual(8200)
    expect(scale.ticks[0]).toBe(scale.min)
    expect(scale.ticks.at(-1)).toBe(scale.max)
    expect(scale.ticks.length).toBeLessThanOrEqual(4)
  })

  it('keeps a small wobble from filling the row', () => {
    const scale = rangeScale(8000, 8005)
    expect(scale.max - scale.min).toBeGreaterThanOrEqual(160)
  })

  it('does not go below 0 for values that do not', () => {
    expect(rangeScale(0, 50).min).toBe(0)
  })

  it('starts at 0 when there is nothing above it', () => {
    expect(rangeScale(0, 0)).toEqual({ min: 0, max: 1, ticks: [0] })
  })
})
