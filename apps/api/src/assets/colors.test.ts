import { describe, expect, it } from 'vitest'
import { APP_COLORS, pickAppColor, type AppColor } from './colors.js'

describe('a new app’s colour', () => {
  it('is picked at random', () => {
    expect(pickAppColor([], () => 0)).toBe(APP_COLORS[0])
    expect(pickAppColor([], () => 0.999)).toBe(APP_COLORS.at(-1))
  })

  it('repeats none before every colour is in use, then starts over', () => {
    const taken: AppColor[] = []
    for (let i = 0; i < APP_COLORS.length * 2; i++) taken.push(pickAppColor(taken))
    expect(new Set(taken.slice(0, APP_COLORS.length)).size).toBe(APP_COLORS.length)
    expect(new Set(taken.slice(APP_COLORS.length)).size).toBe(APP_COLORS.length)
  })

  it('takes no notice of an app without a colour', () => {
    const allButRed = APP_COLORS.filter((color) => color !== 'red')
    expect(pickAppColor([null, ...allButRed])).toBe('red')
  })
})
