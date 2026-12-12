import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DARK_APP_COLORS, DARK_NO_APP_COLOR } from './app-color'

const css = readFileSync(fileURLToPath(new URL('../styles.css', import.meta.url)), 'utf8')
/** Every value a variable is given: the light theme's, then the dark one's, written twice. */
const valuesOf = (variable: string) => [...css.matchAll(new RegExp(`^\\s*${variable}: (#[0-9a-f]{6});`, 'gm'))].map((match) => match[1])

describe('the apps’ colours', () => {
  it.each(Object.entries(DARK_APP_COLORS))('has %s in both themes, the same on a card as in the dark one', (name, hex) => {
    expect(valuesOf(`--app-${name}`)).toEqual([expect.any(String), hex, hex])
  })

  it('draws what is no single app in the dark theme’s grey', () => {
    expect(valuesOf('--faint')).toEqual([expect.any(String), DARK_NO_APP_COLOR, DARK_NO_APP_COLOR])
  })
})
