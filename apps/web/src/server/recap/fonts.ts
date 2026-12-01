// The card fonts travel inside the server bundle as data URLs (`?inline`), so the built server
// needs no font files beside it. Satori takes static TTF, OTF or WOFF files; these are the
// static WOFF cuts, not the variable font the pages use.
import plexRegular from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff?inline'
import plexMedium from '@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff?inline'
import geistSemiBold from '@fontsource/geist/files/geist-latin-600-normal.woff?inline'

export interface CardFont {
  name: string
  data: Buffer
  weight: 400 | 500 | 600
  style: 'normal'
}

const decode = (dataUrl: string) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')

let loaded: CardFont[] | undefined

/** IBM Plex Sans 400 and 500 for everything, Geist 600 for the wordmark. Decoded once. */
export function cardFonts(): CardFont[] {
  loaded ??= [
    { name: 'IBM Plex Sans', data: decode(plexRegular), weight: 400, style: 'normal' },
    { name: 'IBM Plex Sans', data: decode(plexMedium), weight: 500, style: 'normal' },
    { name: 'Geist', data: decode(geistSemiBold), weight: 600, style: 'normal' },
  ]
  return loaded
}
